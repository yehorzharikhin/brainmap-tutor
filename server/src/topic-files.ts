import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractSource, SourceError } from './sources';

/**
 * S-227: what the learner keeps beside a topic's notes: a PDF, a picture or a
 * photo, a text or Markdown file, a Word document, or a link. The file itself
 * is kept next to the database (`attachments/files/`, so backups carry it) with
 * the text read from it beside it (`<id>.txt`); the list lives with the
 * learner's app settings (`profile.preferences.topicFiles`), so it travels with
 * exports.
 */

export type TopicFileKind = 'pdf' | 'image' | 'markdown' | 'text' | 'docx' | 'link';

export interface TopicFile {
  id: string;
  topicId: string;
  name: string;
  kind: TopicFileKind;
  mime: string;
  /** Bytes of the file as uploaded (0 for a link). */
  size: number;
  /** Characters of text read from it, when any. */
  chars: number;
  pages?: number;
  truncated?: boolean;
  /** A link's address. */
  url?: string;
  /** One line for the learner: why a link has no text, or what was found. */
  note?: string;
  addedAt: string;
}

/** The kinds a learner can upload, by extension, with the type each is served as. */
const BY_EXT: Record<string, { kind: Exclude<TopicFileKind, 'link'>; mime: string }> = {
  pdf: { kind: 'pdf', mime: 'application/pdf' },
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  gif: { kind: 'image', mime: 'image/gif' },
  webp: { kind: 'image', mime: 'image/webp' },
  md: { kind: 'markdown', mime: 'text/markdown; charset=utf-8' },
  markdown: { kind: 'markdown', mime: 'text/markdown; charset=utf-8' },
  txt: { kind: 'text', mime: 'text/plain; charset=utf-8' },
  text: { kind: 'text', mime: 'text/plain; charset=utf-8' },
  docx: { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
};
const BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'text/markdown': 'md',
  'text/plain': 'txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** The extension a file is kept under, from its name or else its type; null when Brain does not take it. */
export function fileExt(name: string, type = ''): string | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (BY_EXT[ext]) return ext;
  return BY_MIME[type.split(';')[0]!.trim().toLowerCase()] ?? null;
}

interface Settings {
  appSetting(key: string): unknown;
  setAppSetting(key: string, value: unknown): void;
}

export class TopicFiles {
  constructor(
    private readonly settings: Settings,
    private readonly dir: string,
  ) {}

  private all(): Record<string, TopicFile[]> {
    const raw = this.settings.appSetting('topicFiles');
    return raw && typeof raw === 'object' ? (raw as Record<string, TopicFile[]>) : {};
  }

  private save(all: Record<string, TopicFile[]>): void {
    this.settings.setAppSetting('topicFiles', all);
  }

  private keep(file: TopicFile): TopicFile {
    const all = this.all();
    this.save({ ...all, [file.topicId]: [...(all[file.topicId] ?? []), file] });
    return file;
  }

  /** A topic's files, oldest first. */
  list(topicId: string): TopicFile[] {
    return this.all()[topicId] ?? [];
  }

  find(id: string): TopicFile | null {
    for (const files of Object.values(this.all())) {
      const found = files.find((f) => f.id === id);
      if (found) return found;
    }
    return null;
  }

  private path(file: TopicFile): string {
    const ext = fileExt(file.name, file.mime) ?? 'bin';
    return join(this.dir, `${file.id}.${ext}`);
  }

  /**
   * Where the text read from a file is kept. Beside the file under a name of its own: as `<id>.txt` it was the same
   * file as an uploaded .txt, whose bytes it then replaced (cut at the reading limit). Texts kept before that are
   * still found under the old name.
   */
  private textPath(id: string, forWriting = false): string {
    const own = join(this.dir, `${id}.text.txt`);
    return forWriting || existsSync(own) ? own : join(this.dir, `${id}.txt`);
  }

  /** Keep an uploaded file and the text read from it (none for a picture: it is shown as it is). */
  async add(topicId: string, input: { name: string; type?: string; bytes: Buffer }): Promise<TopicFile> {
    const name = input.name.replace(/[\\/]/g, '-').trim().slice(0, 200) || 'file';
    const ext = fileExt(name, input.type);
    if (!ext) throw new SourceError(`Brain keeps PDFs, pictures, text and Markdown files, and Word documents (.docx). ${name} is none of these.`);
    if (input.bytes.length === 0) throw new SourceError(`${name} is empty.`);
    if (input.bytes.length > MAX_FILE_BYTES) throw new SourceError(`${name} is larger than 25 MB.`);
    const { kind, mime } = BY_EXT[ext]!;
    const named = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.${ext}`;
    let text = '';
    let pages: number | undefined;
    let truncated = false;
    if (kind !== 'image') {
      const out = await extractSource({ name: named, type: mime, bytes: input.bytes });
      text = out.text;
      pages = out.pages;
      truncated = out.truncated;
    }
    const file: TopicFile = { id: randomUUID(), topicId, name: named, kind, mime, size: input.bytes.length, chars: text.length, ...(pages ? { pages } : {}), ...(truncated ? { truncated } : {}), addedAt: new Date().toISOString() };
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.path(file), input.bytes);
    if (text) writeFileSync(this.textPath(file.id, true), text);
    return this.keep(file);
  }

  /** Keep a link, with the text of the page when it could be read (`read` throws when it cannot: the link is kept anyway). */
  async addLink(topicId: string, url: string, read: (url: string) => Promise<{ name: string; text: string; truncated: boolean; note?: string }>): Promise<TopicFile> {
    const address = /^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    try {
      new URL(address);
    } catch {
      throw new SourceError('That is not a web address.');
    }
    let page: { name: string; text: string; truncated: boolean; note?: string } | null = null;
    let note: string | undefined;
    try {
      page = await read(address);
    } catch (error) {
      note = error instanceof Error ? error.message : 'The page could not be read.';
    }
    const file: TopicFile = {
      id: randomUUID(),
      topicId,
      name: (page?.name || new URL(address).hostname + new URL(address).pathname.replace(/\/$/, '')).slice(0, 200),
      kind: 'link',
      mime: 'text/uri-list',
      size: 0,
      chars: page?.text.length ?? 0,
      url: address,
      ...(page?.truncated ? { truncated: true } : {}),
      ...(note ? { note } : page?.note ? { note: page.note } : {}),
      addedAt: new Date().toISOString(),
    };
    if (page?.text) {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.textPath(file.id, true), page.text);
    }
    return this.keep(file);
  }

  /** The file as uploaded, for showing it in its own colours (a PDF in the browser's viewer, a picture). */
  raw(id: string): { file: TopicFile; data: Buffer } | null {
    const file = this.find(id);
    if (!file || file.kind === 'link') return null;
    const path = this.path(file);
    return existsSync(path) ? { file, data: readFileSync(path) } : null;
  }

  /** The text read from a file or a link ('' when there is none). */
  text(id: string): { file: TopicFile; text: string } | null {
    const file = this.find(id);
    if (!file) return null;
    const path = this.textPath(id);
    return { file, text: existsSync(path) ? readFileSync(path, 'utf8') : '' };
  }

  remove(id: string): TopicFile | null {
    const file = this.find(id);
    if (!file) return null;
    const all = this.all();
    this.save({ ...all, [file.topicId]: (all[file.topicId] ?? []).filter((f) => f.id !== id) });
    if (file.kind !== 'link') rmSync(this.path(file), { force: true });
    for (const name of [`${id}.text.txt`, `${id}.txt`]) rmSync(join(this.dir, name), { force: true });
    return file;
  }
}
