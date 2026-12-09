import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { scriptedProvider } from '../src/ai/providers/scripted';
import type { ChatRequest } from '../src/ai/types';
import { inlineRuns, markdownParagraphs, markdownToDocx } from '../src/docx';
import { fileExt } from '../src/topic-files';

/** A one-page PDF with a line of text, written by hand. */
function tinyPdf(text: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A Word document with one paragraph, as Word writes the minimum. */
function tinyDocx(text: string): Buffer {
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
    }),
  );
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('a topic’s files (S-227) and the cheat sheet’s options and Word file (S-229)', () => {
  let dir: string;
  let server: BrainServer;
  const asked: ChatRequest[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'brain-files-'));
    const scripted = scriptedProvider();
    const watching = {
      ...scripted,
      chat(request: ChatRequest, settings: Parameters<typeof scripted.chat>[1]) {
        asked.push(request);
        return scripted.chat(request, settings);
      },
    };
    server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [watching] });
  }, 60_000);

  afterAll(async () => {
    // The whole server (and its database) closes first: Windows will not delete an open file.
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = (topicId: string, name: string, type: string, body: Buffer) =>
    server.app.inject({ method: 'POST', url: `/api/topics/${topicId}/files`, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type }, payload: body });

  it('keeps a PDF, a picture, Markdown and a Word document beside a topic, serves each as it is and as text, and deletes them', async () => {
    const topic = 'arrays-hashing';
    const pdf = await upload(topic, 'Lecture 3 – hashing.pdf', 'application/pdf', tinyPdf('Open addressing'));
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.json().file).toMatchObject({ name: 'Lecture 3 – hashing.pdf', kind: 'pdf', mime: 'application/pdf', pages: 1 });
    const image = await upload(topic, 'board', 'image/png', PNG);
    expect(image.json().file).toMatchObject({ name: 'board.png', kind: 'image', chars: 0 });
    const md = await upload(topic, 'summary.md', 'text/markdown', Buffer.from('# Hashing\n\nLinear probing.'));
    expect(md.json().file).toMatchObject({ kind: 'markdown', chars: 26 });
    const docx = await upload(topic, 'essay.docx', '', tinyDocx('Chaining keeps a list per slot.'));
    expect(docx.statusCode, docx.body).toBe(200);
    expect(docx.json().file.kind).toBe('docx');

    // Refused: an unknown kind, an empty file, an unknown topic, a body that is not the file.
    expect((await upload(topic, 'tool.exe', 'application/x-msdownload', Buffer.from('MZ'))).statusCode).toBe(400);
    expect((await upload(topic, 'empty.txt', 'text/plain', Buffer.alloc(0))).statusCode).toBe(400);
    expect((await upload('nope', 'a.txt', 'text/plain', Buffer.from('x'))).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'POST', url: `/api/topics/${topic}/files`, payload: { name: 'a' } })).statusCode).toBe(415);

    const list = (await server.app.inject({ url: `/api/topics/${topic}/files` })).json().files;
    expect(list.map((f: { name: string }) => f.name)).toEqual(['Lecture 3 – hashing.pdf', 'board.png', 'summary.md', 'essay.docx']);

    const raw = await server.app.inject({ url: `/api/files/${pdf.json().file.id}` });
    expect(raw.headers['content-type']).toBe('application/pdf');
    expect(raw.headers['content-disposition']).toMatch(/^inline;/);
    expect(raw.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await server.app.inject({ url: `/api/files/${pdf.json().file.id}/text` })).json().text).toContain('Open addressing');
    expect((await server.app.inject({ url: `/api/files/${docx.json().file.id}/text` })).json().text).toBe('Chaining keeps a list per slot.');
    expect((await server.app.inject({ url: `/api/files/${image.json().file.id}` })).headers['content-type']).toBe('image/png');

    // Kept next to the database, so backups carry them.
    const kept = join(dir, 'attachments', 'files');
    expect(readdirSync(kept).length).toBe(7); // four files and three texts (a picture has none)
    expect((await server.app.inject({ method: 'DELETE', url: `/api/files/${pdf.json().file.id}` })).json().ok).toBe(true);
    expect((await server.app.inject({ method: 'DELETE', url: `/api/files/${pdf.json().file.id}` })).statusCode).toBe(404);
    expect((await server.app.inject({ url: `/api/files/${pdf.json().file.id}` })).statusCode).toBe(404);
    expect(existsSync(join(kept, `${pdf.json().file.id}.pdf`))).toBe(false);
    expect((await server.app.inject({ url: `/api/topics/${topic}/files` })).json().files).toHaveLength(3);
  });

  it('keeps a text file as it was uploaded, beside the text read from it (the text replaced the file, cut short)', async () => {
    const body = Buffer.from(`${'A line of notes that is forty chars long.\n'.repeat(3200)}The last line.`);
    const txt = await upload('arrays-hashing', 'notes.txt', 'text/plain', body);
    expect(txt.statusCode, txt.body).toBe(200);
    const { id, chars } = txt.json().file;
    expect(chars).toBeLessThan(body.length);
    const raw = await server.app.inject({ url: `/api/files/${id}` });
    expect(raw.rawPayload.equals(body)).toBe(true);
    expect((await server.app.inject({ url: `/api/files/${id}/text` })).json().text.length).toBe(chars);
    const kept = join(dir, 'attachments', 'files');
    expect((await server.app.inject({ method: 'DELETE', url: `/api/files/${id}` })).json().ok).toBe(true);
    expect(readdirSync(kept).filter((f) => f.startsWith(id))).toEqual([]);
  });

  it('keeps a link even when its page cannot be read, and says why', async () => {
    const res = await server.app.inject({ method: 'POST', url: '/api/topics/arrays-hashing/files/link', payload: { url: 'http://127.0.0.1:9/nothing-here' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().file).toMatchObject({ kind: 'link', url: 'http://127.0.0.1:9/nothing-here', chars: 0 });
    expect(res.json().file.note).toBeTruthy();
    expect((await server.app.inject({ url: `/api/files/${res.json().file.id}` })).statusCode).toBe(404);
    expect((await server.app.inject({ url: `/api/files/${res.json().file.id}/text` })).json().text).toBe('');
    expect((await server.app.inject({ method: 'POST', url: '/api/topics/arrays-hashing/files/link', payload: { url: 'x' } })).statusCode).toBe(400);
  });

  it('knows a file by its name, else its type', () => {
    expect(fileExt('a.PDF')).toBe('pdf');
    expect(fileExt('photo', 'image/jpeg')).toBe('jpg');
    expect(fileExt('notes', 'text/markdown; charset=utf-8')).toBe('md');
    expect(fileExt('page.html', 'text/html')).toBeNull();
  });

  it('writes a cheat sheet with the learner’s instructions and page count, keeps them, and Rewrite asks the same', async () => {
    const drafted = await server.app.inject({ method: 'POST', url: '/api/map/draft', payload: { kind: 'course', courseTitle: 'Signals and Systems', sources: [{ name: 'syllabus.md', text: 'Signals and Systems\n\nWeek 1: Fourier series\nWeek 2: The z-transform' }] } });
    const proposal = drafted.body.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'proposal').proposal;
    expect((await server.app.inject({ method: 'POST', url: `/api/map/proposals/${proposal.id}/apply`, payload: {} })).json().ok).toBe(true);
    const [course] = (await server.app.inject({ url: '/api/courses' })).json();
    const exam = (await server.app.inject({ method: 'POST', url: `/api/courses/${course.id}/exams`, payload: { title: 'Midterm', topicIds: course.topicIds } })).json().exam;

    expect((await server.app.inject({ url: `/api/exams/${exam.id}/notes` })).json().sheetOptions).toEqual({ instructions: '', pages: 1 });
    const first = await server.app.inject({ method: 'POST', url: `/api/exams/${exam.id}/cheatsheet`, payload: { instructions: 'focus on proofs', pages: 2 } });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().options).toEqual({ instructions: 'focus on proofs', pages: 2 });
    let prompt = asked.at(-1)!;
    expect(prompt.system).toMatch(/^You write a cheat sheet/);
    expect(JSON.stringify(prompt)).toContain('The learner asks: focus on proofs');
    expect(JSON.stringify(prompt)).toContain('at most about 1100 words, to print on 2 pages');
    const notes = (await server.app.inject({ url: `/api/exams/${exam.id}/notes` })).json();
    expect(notes.sheetOptions).toEqual({ instructions: 'focus on proofs', pages: 2 });
    expect(notes.cheatsheet).toBe(first.json().markdown);

    // Rewrite sends nothing new: the kept instructions and length are asked again.
    const again = await server.app.inject({ method: 'POST', url: `/api/exams/${exam.id}/cheatsheet`, payload: {} });
    expect(again.json().options).toEqual({ instructions: 'focus on proofs', pages: 2 });
    prompt = asked.at(-1)!;
    expect(JSON.stringify(prompt)).toContain('The learner asks: focus on proofs');
    expect((await server.app.inject({ method: 'POST', url: `/api/exams/${exam.id}/cheatsheet`, payload: { pages: 9 } })).statusCode).toBe(400);
  });

  it('turns Markdown into a Word document that opens as a zip with word/document.xml', async () => {
    const md = '## Fourier series\n\n- **Period** $T$: the signal repeats\n- uses `sin` and *cos*\n  - nested\n1. first step\n\nA plain line\nthat continues.\n\n```\ncode & <tags>\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    const bytes = markdownToDocx('Cheat sheet: Midterm', md, new Date('2026-11-29T10:00:00Z'));
    const files = unzipSync(bytes);
    expect(Object.keys(files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml']);
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml).toContain('<w:pStyle w:val="Title"/>');
    expect(xml).toContain('<w:pStyle w:val="Heading2"/>');
    expect(xml).toContain('<w:b/></w:rPr><w:t xml:space="preserve">Period</w:t>');
    expect(xml).toContain('code &amp; &lt;tags&gt;');
    expect(xml).toContain('A plain line that continues.');
    expect(xml).toContain('1    2');
    expect(xml).not.toContain('|---');
    // A reader of real Word files reads it back.
    const mammoth = await import('mammoth');
    const back = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
    expect(back).toContain('Cheat sheet: Midterm');
    expect(back).toContain('Fourier series');
    expect(back).toContain('• Period $T$: the signal repeats');
    expect(markdownParagraphs('# A\n\ntext')).toHaveLength(2);
    expect(inlineRuns('a **b** _c_ `d`')).toEqual([{ text: 'a ' }, { text: 'b', bold: true }, { text: ' ' }, { text: 'c', italic: true }, { text: ' ' }, { text: 'd', code: true }]);

    const res = await server.app.inject({ method: 'POST', url: '/api/export/docx', payload: { title: 'Cheat sheet', markdown: md, name: 'midterm-cheat-sheet.docx' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(res.headers['content-disposition']).toBe('attachment; filename="midterm-cheat-sheet.docx"');
    expect(Object.keys(unzipSync(new Uint8Array(res.rawPayload)))).toContain('word/document.xml');
  });
});
