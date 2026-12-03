/**
 * Learning sources (ADR 0010, extension point 1): turn something the learner
 * brings (a file, typed or dictated notes) into plain text the map drafter can
 * read. A source never writes to the database; only an applied map proposal
 * does, through `Editor.run`.
 *
 * To add one: implement `Source` below or in its own file, add it to
 * `SOURCES` (first match wins), add a fixture test in `server/test/map.test.ts`.
 */

import { historySource } from './history';

export interface SourceInput {
  name: string;
  /** MIME type the browser reported, if any. */
  type?: string;
  /** File contents. */
  bytes?: Buffer;
  /** Text typed or dictated, when there is no file. */
  text?: string;
}

export interface SourceText {
  name: string;
  /** Which source read it: pdf, docx, markdown, text. */
  kind: string;
  text: string;
  /** Pages read, for documents that have them. */
  pages?: number;
  /** True when the text was cut to `MAX_SOURCE_CHARS`. */
  truncated: boolean;
}

export interface Source {
  id: string;
  label: string;
  accepts(input: SourceInput): boolean;
  extract(input: SourceInput): Promise<Omit<SourceText, 'truncated' | 'name'>>;
}

export class SourceError extends Error {}

/** About 15k tokens per document: enough for a syllabus or a CV, cheap enough for a map edit. */
export const MAX_SOURCE_CHARS = 60_000;

const ext = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';

const tidy = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const pdfSource: Source = {
  id: 'pdf',
  label: 'PDF (text)',
  accepts: (i) => ext(i.name) === 'pdf' || i.type === 'application/pdf',
  async extract(input) {
    if (!input.bytes) throw new SourceError('The PDF arrived empty.');
    const { extractText, getDocumentProxy } = await import('unpdf');
    let pdf;
    try {
      pdf = await getDocumentProxy(new Uint8Array(input.bytes));
    } catch {
      throw new SourceError(`${input.name} could not be opened as a PDF.`);
    }
    const { totalPages, text } = await extractText(pdf, { mergePages: true });
    const clean = tidy(Array.isArray(text) ? text.join('\n\n') : text);
    if (!clean) throw new SourceError(`${input.name} has no text layer (a scan?). Paste the text instead.`);
    return { kind: 'pdf', text: clean, pages: totalPages };
  },
};

const docxSource: Source = {
  id: 'docx',
  label: 'Word document',
  accepts: (i) => ext(i.name) === 'docx' || i.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  async extract(input) {
    if (!input.bytes) throw new SourceError('The document arrived empty.');
    const mammoth = await import('mammoth');
    try {
      const { value } = await mammoth.extractRawText({ buffer: input.bytes });
      return { kind: 'docx', text: tidy(value) };
    } catch {
      throw new SourceError(`${input.name} could not be read as a Word document.`);
    }
  },
};

const markdownSource: Source = {
  id: 'markdown',
  label: 'Markdown',
  accepts: (i) => ['md', 'markdown'].includes(ext(i.name)) || i.type === 'text/markdown',
  async extract(input) {
    return { kind: 'markdown', text: tidy(input.text ?? input.bytes?.toString('utf8') ?? '') };
  },
};

const TEXT_EXT = new Set(['txt', 'text', 'csv', 'tsv', 'json', 'yaml', 'yml', 'org', 'rst', 'tex', 'html', 'htm']);

const textSource: Source = {
  id: 'text',
  label: 'Plain text and notes',
  accepts: (i) => i.text !== undefined || TEXT_EXT.has(ext(i.name)) || (i.type ?? '').startsWith('text/'),
  async extract(input) {
    const raw = input.text ?? input.bytes?.toString('utf8') ?? '';
    const text = /\.html?$/i.test(input.name) ? raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ') : raw;
    return { kind: 'text', text: tidy(text) };
  },
};

/** The sources registry, most specific first. */
const SOURCES: Source[] = [pdfSource, docxSource, historySource(MAX_SOURCE_CHARS - 200), markdownSource, textSource];

export async function extractSource(input: SourceInput): Promise<SourceText> {
  const source = SOURCES.find((s) => s.accepts(input));
  if (!source) throw new SourceError(`Brain cannot read ${input.name} yet. PDF, Word (.docx), Markdown and text files work, and a ChatGPT or Claude export (.zip).`);
  const out = await source.extract(input);
  if (!out.text) throw new SourceError(`${input.name} has no text in it.`);
  const truncated = out.text.length > MAX_SOURCE_CHARS;
  return { ...out, name: input.name, text: truncated ? out.text.slice(0, MAX_SOURCE_CHARS) : out.text, truncated };
}
