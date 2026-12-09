import type { FastifyInstance } from 'fastify';

/**
 * Brain answers its own page on this computer and nothing else (SECURITY.md, ADR 0037).
 *
 * A page of another site, open in the same browser, could not read an answer
 * (no CORS headers are sent), but its requests arrived: every `POST` that
 * needs no body went through (undo an edit by its number, end the session,
 * start a model call), and so did the live socket. A name pointed at this
 * computer after the page had loaded (DNS rebinding) made such a page the
 * same origin as Brain, with everything open. Three checks close that:
 *
 * 1. Bound to this computer only (the default), a request must name it:
 *    `localhost`, `127.0.0.1` or `[::1]` in `Host`. Any other name is a
 *    rebound one. With `HOST` set to another address the learner has opened
 *    Brain to their network, and the names it is reached by are theirs.
 * 2. The browser's word that a request to the API or the socket comes from
 *    another site (`Sec-Fetch-Site: cross-site`) refuses it. Opening an
 *    address of Brain's from a link elsewhere stays possible: it changes
 *    nothing and its answer goes to the learner, not to that site.
 * 3. A request that changes something, or opens the socket, and says where it
 *    comes from (`Origin`) must come from this computer or from the address
 *    it is sent to. The app, the development page on another port, the MCP
 *    client and the tests (which send no `Origin`) pass.
 */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function parse(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    return new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    return null;
  }
}

/** Whether a request with these headers may be answered. Exported for the tests. */
export function allowed(boundTo: string, request: { method: string; url: string; headers: Record<string, string | string[] | undefined> }): boolean {
  const header = (name: string) => {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  // A request without the header is not a browser's (every browser sends it), so not a page's.
  const named = header('host');
  const host = parse(named);
  if (LOOPBACK.has(boundTo.toLowerCase()) && named !== undefined && !(host && LOOPBACK.has(host.hostname))) return false;

  const path = request.url.split('?')[0]!;
  const socket = path === '/ws';
  if (!socket && !path.startsWith('/api/')) return true;
  const reads = request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS';
  if (header('sec-fetch-site') === 'cross-site' && !(reads && !socket && header('sec-fetch-mode') === 'navigate')) return false;

  const origin = header('origin');
  if (origin === undefined || (reads && !socket)) return true;
  // `null` (a sandboxed frame, a file) parses to no known name and is refused.
  const from = parse(origin);
  return Boolean(from && (LOOPBACK.has(from.hostname) || (host && from.host === host.host)));
}

export function registerGuard(app: FastifyInstance, boundTo: string): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!allowed(boundTo, request)) return reply.code(403).send({ error: 'Brain answers only its own page on this computer.' });
  });
}
