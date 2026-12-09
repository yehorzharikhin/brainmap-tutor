/**
 * Reading what the learner attaches (S-63): documents become text through the
 * server's sources (PDF, Word, Markdown, text), images are read here, made
 * smaller when large (fewer tokens), and sent as base64.
 */

export const DOCUMENT_ACCEPT = '.pdf,.docx,.md,.markdown,.txt,.text,.csv,.html,.htm,.tex,.org,.rst,application/pdf,text/*';
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const TEXT_FILE = /\.(txt|md|markdown|text|csv|tsv|org|rst|tex|json|ya?ml)$/i;
/** Past this, a paste becomes an attachment instead of filling the field. */
export const LONG_PASTE = 2000;
/** What one message carries (the server's `MAX_ATTACHMENTS`), and the most typed text it takes. */
export const MAX_FILES = 6;
export const MAX_TYPED = 20_000;
const MAX_SIDE = 1600;

export const readAsBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });

export interface ReadDocument {
  text: string;
  chars: number;
  pages?: number;
  truncated: boolean;
}

/** A document's text, through `POST /api/sources/extract`. */
export async function readDocument(file: File): Promise<ReadDocument> {
  if (file.size > 25 * 1024 * 1024) throw new Error('Larger than 25 MB. Attach a shorter file.');
  // S-212: a picture is written out as text by the learner's AI, so a screenshot can be material like any document.
  if (IMAGE_TYPES.includes(file.type as ImageType)) {
    const image = await readImage(file);
    const res = await fetch('/api/sources/read-image', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: file.name || 'screenshot.png', mime: image.mime, data: image.data }) });
    const data = (await res.json().catch(() => ({}))) as ReadDocument & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Brain answered ${res.status}.`);
    return data;
  }
  const body = TEXT_FILE.test(file.name) || file.type.startsWith('text/') ? { name: file.name, type: file.type, text: await file.text() } : { name: file.name, type: file.type, data: await readAsBase64(file) };
  const res = await fetch('/api/sources/extract', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as ReadDocument & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Brain answered ${res.status}.`);
  return data;
}

export const isImage = (file: File) => (IMAGE_TYPES as readonly string[]).includes(file.type);

/** An image as base64, scaled down to at most 1600 px a side (as JPEG unless it is a small PNG or a GIF). */
export async function readImage(file: File): Promise<{ mime: ImageType; data: string; url: string }> {
  if (!isImage(file)) throw new Error('Attach a PNG, JPEG, GIF or WebP image.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Larger than 20 MB. Attach a smaller image.');
  let blob: Blob = file;
  let mime = file.type as ImageType;
  if (mime !== 'image/gif') {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap && (Math.max(bitmap.width, bitmap.height) > MAX_SIDE || file.size > 1.5 * 1024 * 1024)) {
      const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
      if (out) {
        blob = out;
        mime = 'image/jpeg';
      }
    }
    bitmap?.close();
  }
  if (blob.size > 5 * 1024 * 1024) throw new Error('Still larger than 5 MB after shrinking. Attach a smaller image.');
  return { mime, data: await readAsBase64(blob), url: URL.createObjectURL(blob) };
}

/** A short size note for a chip: pages, thousands of characters, or "image". */
export function sizeNote(f: { kind?: 'text' | 'image'; pages?: number; chars?: number; truncated?: boolean }): string {
  if (f.kind === 'image') return 'image';
  const size = f.pages ? `${f.pages} ${f.pages === 1 ? 'page' : 'pages'}` : f.chars !== undefined ? `${Math.max(1, Math.round(f.chars / 1000))}k characters` : '';
  return `${size}${f.truncated ? ', the first part' : ''}`;
}

/** S-182: a web page read by Brain; `TokenNeeded` when it is a Canvas site and Brain has no access token for it yet. */
export interface FetchedPage {
  name: string;
  text: string;
  chars: number;
  truncated: boolean;
  note: string;
}
export class TokenNeeded extends Error {
  constructor(
    readonly host: string,
    message: string,
    /** Where in the school's Canvas the token is made. */
    readonly tokenUrl?: string,
  ) {
    super(message);
  }
}
export async function fetchPage(url: string, token?: string): Promise<FetchedPage> {
  const res = await fetch('/api/sources/fetch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(token ? { url, token } : { url }) });
  const data = (await res.json().catch(() => ({}))) as Partial<FetchedPage> & { error?: string; needs?: string; host?: string; tokenUrl?: string };
  if (data.needs === 'canvas-token' && data.host) throw new TokenNeeded(data.host, data.error ?? 'This site needs an access token.', data.tokenUrl);
  if (!res.ok || !data.text) throw new Error(data.error ?? 'That page could not be read.');
  return data as FetchedPage;
}
