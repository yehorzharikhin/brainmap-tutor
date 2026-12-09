import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { extractSource, MAX_SOURCE_CHARS } from '../src/sources';
import { historyText } from '../src/sources/history';
import { fetchPage, pageText } from '../src/sources/web';

const page = (body: string, init: ResponseInit = { headers: { 'content-type': 'text/html; charset=utf-8' } }) => (async () => new Response(body, init)) as unknown as typeof fetch;
const COURSE = `<html><head><title>CS 201 &amp; Machine Architecture</title><style>p{color:red}</style></head><body><nav>Home | Courses | Login</nav>
<main><h1>CS 201</h1><p>Week 1: data representation, two&#39;s complement.</p><ul><li>Week 2: assembly</li><li>Week 3: the stack</li></ul>
<script>track()</script><p>${'The course covers caches, virtual memory and linking. '.repeat(12)}</p></main><footer>Contact us</footer></body></html>`;

describe('a website as a source (S-111)', () => {
  it('reads the main part of a page as text, with its title', () => {
    const { title, text } = pageText(COURSE);
    expect(title).toBe('CS 201 & Machine Architecture');
    expect(text).toContain("## CS 201\nWeek 1: data representation, two's complement.");
    expect(text).toContain('- Week 2: assembly\n- Week 3: the stack');
    expect(text).not.toMatch(/track\(\)|Login|Contact us|color:red/);
  });

  it('fetches one public page and says what it found', async () => {
    const out = await fetchPage('example.edu/cs201', page(COURSE));
    expect(out).toMatchObject({ kind: 'web', name: 'CS 201 & Machine Architecture', url: 'https://example.edu/cs201', truncated: false });
    expect(out.note).toMatch(/^about \d+ words from example\.edu$/);
  });

  it('reads a page whose address has a stray percent sign (it answered with a server error)', async () => {
    for (const address of ['https://example.com/progress/100%_done', 'https://example.com/caf%E9']) expect((await fetchPage(address, page(COURSE))).kind, address).toBe('web');
  });

  it('says why when a page cannot be read', async () => {
    await expect(fetchPage('ftp://example.edu/x')).rejects.toThrow('Only http and https');
    await expect(fetchPage('https://canvas.example.edu', page('', { status: 403 }))).rejects.toThrow('is behind a sign-in');
    await expect(fetchPage('https://canvas.example.edu', page('<html><form><input type="password"></form></html>'))).rejects.toThrow('shows a sign-in page');
    await expect(fetchPage('https://app.example.com', page('<html><body><div id="root"></div></body></html>'))).rejects.toThrow('almost no text');
    await expect(fetchPage('https://example.edu', (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).rejects.toThrow('could not be reached');
  });
});

describe('learning history from another AI (S-120)', () => {
  const chatgpt = [
    { title: 'Binary search edge cases', create_time: 1_760_000_000, mapping: { a: { message: { author: { role: 'user' }, create_time: 1, content: { parts: ['Why does my binary search loop forever when lo = mid?'] } } }, b: { message: { author: { role: 'assistant' }, content: { parts: ['Because…'] } } } } },
    { title: 'Bayes rule practice', create_time: 1_770_000_000, mapping: { a: { message: { author: { role: 'user' }, create_time: 1, content: { parts: ['Quiz me on conditional probability'] } } } } },
    { title: 'Empty', create_time: 1, mapping: {} },
  ];
  const claude = [{ name: 'Lagrangian mechanics', created_at: '2026-10-02T10:00:00Z', chat_messages: [{ sender: 'human', text: 'Derive the pendulum equation' }, { sender: 'assistant', text: '…' }] }];

  it('turns a ChatGPT or a Claude export into a short list, newest first', () => {
    const out = historyText(chatgpt, 5000)!;
    expect(out).toMatchObject({ from: 'ChatGPT', count: 2 });
    expect(out.text.split('\n').slice(1)).toEqual(['- 2026-02 Bayes rule practice (1): Quiz me on conditional probability', '- 2025-10 Binary search edge cases (1): Why does my binary search loop forever when lo = mid?']);
    expect(historyText(claude, 5000)!.text).toContain('- 2026-10 Lagrangian mechanics (1): Derive the pendulum equation');
    expect(historyText({ some: 'json' }, 5000)).toBeNull();
  });

  it('keeps a long history within the budget by shortening the excerpts', () => {
    const many = Array.from({ length: 900 }, (_, i) => ({ ...chatgpt[0]!, title: `Conversation number ${i} about a subject`, create_time: 1_700_000_000 + i }));
    const out = historyText(many, MAX_SOURCE_CHARS - 200)!;
    expect(out.count).toBe(900);
    expect(out.text.length).toBeLessThan(MAX_SOURCE_CHARS);
  });

  it('reads the export as the zip that was downloaded, or as its conversations.json', async () => {
    const zip = Buffer.from(zipSync({ 'user.json': strToU8('{}'), 'conversations.json': strToU8(JSON.stringify(chatgpt)) }));
    const fromZip = await extractSource({ name: 'chatgpt-export.zip', type: 'application/zip', bytes: zip });
    expect(fromZip).toMatchObject({ kind: 'history', truncated: false });
    expect(fromZip.text).toContain('Learning history from ChatGPT: 2 conversations');
    expect((await extractSource({ name: 'conversations.json', text: JSON.stringify(claude) })).kind).toBe('history');
    // Any other JSON stays a plain text source.
    expect((await extractSource({ name: 'notes.json', text: '{"a": 1}' })).kind).toBe('text');
    await expect(extractSource({ name: 'photos.zip', type: 'application/zip', bytes: Buffer.from(zipSync({ 'a.txt': strToU8('x') })) })).rejects.toThrow('no conversations.json');
  });
});
