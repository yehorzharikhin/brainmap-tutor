/**
 * A counting reverse proxy for the Cursor CLI (S-290). The CLI takes its API
 * endpoint from `--endpoint` (or CURSOR_API_ENDPOINT); pointed at
 * `http://127.0.0.1:<port>`, it talks HTTP/2 without TLS (or HTTP/1.1) to
 * this proxy, which forwards every request to the real endpoint over TLS and
 * keeps what the CLI sent: path, bytes, and the text inside the Connect/gRPC
 * frames (protobuf strings, gzip undone), counted with o200k_base. Cursor adds
 * its own system prompt and tools on its servers, so the proxy sees only the
 * client's part; the CLI's own usage report gives the whole.
 */
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import { gunzipSync } from 'node:zlib';
import { countTokens } from './tokens';

export interface ProxiedRequest {
  at: number;
  path: string;
  protocol: 'h2' | 'http1';
  requestBytes: number;
  responseBytes: number;
  status?: number;
  /** Readable strings found in the request's protobuf messages, longest first (the first 20). */
  strings: string[];
  /** Tokens of every readable string in the request. */
  textTokens: number;
}

export interface CountingProxy {
  url: string;
  requests: ProxiedRequest[];
  /** TCP connections the CLI opened (a connection without requests means it spoke something else, such as TLS). */
  connections: () => number;
  close(): Promise<void>;
}

/** Strings in a protobuf message: every length-delimited field that is readable UTF-8; nested messages are walked. */
export function protobufStrings(buf: Buffer, depth = 0, out: string[] = []): string[] {
  let i = 0;
  const varint = (): number | null => {
    let shift = 0;
    let value = 0;
    while (i < buf.length && shift < 64) {
      const b = buf[i++]!;
      value += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) return value;
      shift += 7;
    }
    return null;
  };
  while (i < buf.length) {
    const key = varint();
    if (key === null || key === 0) return out;
    const wire = key % 8;
    if (wire === 0) {
      if (varint() === null) return out;
    } else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      const len = varint();
      if (len === null || i + len > buf.length) return out;
      const field = buf.subarray(i, i + len);
      i += len;
      const before = out.length;
      if (depth < 24 && len > 1) protobufStrings(field, depth + 1, out);
      // A field that parsed as a message with strings inside is a message; otherwise it may be text.
      if (out.length === before) {
        const text = field.toString('utf8');
        if (text.length > 0 && !text.includes('�') && /^[\P{Cc}\n\r\t]*$/u.test(text)) out.push(text);
      }
    } else return out;
  }
  return out;
}

/** The messages inside Connect or gRPC frames (1 flag byte, 4 length bytes, the message; flag bit 1 = compressed). */
export function frames(body: Buffer, contentType: string): Buffer[] {
  if (!/grpc|connect/.test(contentType) || /json/.test(contentType)) return [body];
  const out: Buffer[] = [];
  let i = 0;
  while (i + 5 <= body.length) {
    const flags = body[i]!;
    const len = body.readUInt32BE(i + 1);
    const msg = body.subarray(i + 5, i + 5 + len);
    i += 5 + len;
    if (flags & 0x02) continue; // end-of-stream trailer
    try {
      out.push(flags & 0x01 ? gunzipSync(msg) : msg);
    } catch {
      out.push(msg);
    }
  }
  return out.length ? out : [body];
}

function textOf(body: Buffer, contentType: string): { strings: string[]; tokens: number } {
  if (/json/.test(contentType)) {
    const text = body.toString('utf8');
    return { strings: [text.slice(0, 500)], tokens: countTokens(text) };
  }
  const strings = frames(body, contentType).flatMap((m) => protobufStrings(m));
  // Ids, hashes and paths are strings too; count them, they are sent.
  return { strings: [...strings].sort((a, b) => b.length - a.length).slice(0, 20), tokens: strings.reduce((n, s) => n + countTokens(s), 0) };
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host', 'http2-settings']);

export async function startCountingProxy(options: { upstream?: string; port?: number } = {}): Promise<CountingProxy> {
  const upstream = new URL(options.upstream ?? 'https://api2.cursor.sh');
  const requests: ProxiedRequest[] = [];
  let session: http2.ClientHttp2Session | null = null;
  const upstreamSession = () => {
    if (!session || session.closed || session.destroyed) {
      session = http2.connect(upstream.origin);
      session.on('error', () => (session = null));
    }
    return session;
  };

  const h2 = http2.createServer();
  h2.on('stream', (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
    const chunks: Buffer[] = [];
    const path = String(headers[':path']);
    const contentType = String(headers['content-type'] ?? '');
    const forward: http2.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(headers)) if (!HOP.has(k) && k !== ':authority' && k !== ':scheme') forward[k] = v;
    forward[':authority'] = upstream.host;
    forward[':scheme'] = 'https';
    const record: ProxiedRequest = { at: Date.now(), path, protocol: 'h2', requestBytes: 0, responseBytes: 0, strings: [], textTokens: 0 };
    requests.push(record);
    let up: http2.ClientHttp2Stream;
    try {
      up = upstreamSession().request(forward);
    } catch {
      stream.respond({ ':status': 502 });
      stream.end();
      return;
    }
    stream.on('data', (c: Buffer) => {
      chunks.push(c);
      record.requestBytes += c.length;
      up.write(c);
    });
    stream.on('end', () => {
      up.end();
      const t = textOf(Buffer.concat(chunks), contentType);
      record.strings = t.strings;
      record.textTokens = t.tokens;
    });
    stream.on('close', () => up.close());
    up.on('response', (h) => {
      record.status = Number(h[':status']);
      const back: http2.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(h)) if (!HOP.has(k)) back[k] = v;
      if (!stream.destroyed) stream.respond(back, { waitForTrailers: true });
    });
    let trailers: http2.OutgoingHttpHeaders = {};
    up.on('trailers', (t) => (trailers = Object.fromEntries(Object.entries(t).filter(([k]) => !HOP.has(k)))));
    stream.on('wantTrailers', () => stream.sendTrailers(trailers));
    up.on('data', (c: Buffer) => {
      record.responseBytes += c.length;
      if (!stream.destroyed) stream.write(c);
    });
    up.on('end', () => !stream.destroyed && stream.end());
    up.on('error', () => !stream.destroyed && stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR));
  });

  const h1 = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    const record: ProxiedRequest = { at: Date.now(), path: req.url ?? '/', protocol: 'http1', requestBytes: 0, responseBytes: 0, strings: [], textTokens: 0 };
    requests.push(record);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k)));
    const up = https.request({ host: upstream.hostname, port: upstream.port || 443, method: req.method, path: req.url, headers: { ...headers, host: upstream.host } }, (r) => {
      record.status = r.statusCode;
      res.writeHead(r.statusCode ?? 502, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k))) as http.OutgoingHttpHeaders);
      r.on('data', (c: Buffer) => (record.responseBytes += c.length));
      r.pipe(res);
    });
    up.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    req.on('data', (c: Buffer) => {
      chunks.push(c);
      record.requestBytes += c.length;
    });
    req.on('end', () => {
      const t = textOf(Buffer.concat(chunks), String(req.headers['content-type'] ?? ''));
      record.strings = t.strings;
      record.textTokens = t.tokens;
    });
    req.pipe(up);
  });

  // One port for both: HTTP/2 with prior knowledge starts with its preface, anything else is HTTP/1.1.
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    socket.once('readable', () => {
      const head = socket.read(24) as Buffer | null;
      if (head) socket.unshift(head);
      (head?.toString('latin1').startsWith('PRI * HTTP/2.0') ? h2 : h1).emit('connection', socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        (session as http2.ClientHttp2Session | null)?.close();
        server.close(() => resolve());
        h2.close();
        h1.close();
      }),
  };
}
