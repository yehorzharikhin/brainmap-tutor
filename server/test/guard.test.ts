import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { allowed } from '../src/guard';

let dir: string;
let server: BrainServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-guard-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault') });
  await server.app.ready();
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (method: 'GET' | 'POST', url: string, headers: Record<string, string>) => server.app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) });

describe("only Brain's own page on this computer is answered", () => {
  it("another site's page cannot change anything, read anything or open the live socket", async () => {
    const topic = server.store.graph().topics[0]!.id;
    // A request that needs no body used to go through from any page.
    for (const url of [`/api/topics/${topic}/skip`, '/api/sessions/close', '/api/undo/1']) {
      expect((await ask('POST', url, { origin: 'https://elsewhere.example' })).statusCode, url).toBe(403);
      expect((await ask('POST', url, { 'sec-fetch-site': 'cross-site' })).statusCode, url).toBe(403);
      expect((await ask('POST', url, { origin: 'null' })).statusCode, url).toBe(403);
    }
    expect((await ask('GET', '/api/graph', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })).statusCode).toBe(403);
    await expect(server.app.injectWS('/ws', { headers: { host: 'localhost:4747', origin: 'https://elsewhere.example' } })).rejects.toThrow(/403/);
    await expect(server.app.injectWS('/ws', { headers: { host: 'elsewhere.example:4747', origin: 'http://elsewhere.example:4747' } })).rejects.toThrow(/403/);
    // A name pointed at this computer after the page loaded: the same origin to the browser, another name to Brain.
    expect((await ask('GET', '/api/graph', { host: 'elsewhere.example' })).statusCode).toBe(403);
    expect((await ask('GET', '/', { host: 'elsewhere.example:4747' })).statusCode).toBe(403);
    expect((await ask('POST', `/api/topics/${topic}/skip`, { host: 'elsewhere.example', origin: 'http://elsewhere.example' })).statusCode).toBe(403);
  });

  it('the app, the development page, a link from elsewhere and clients without a browser pass', async () => {
    const topic = server.store.graph().topics[0]!.id;
    expect((await ask('GET', '/api/graph', {})).statusCode).toBe(200);
    expect((await ask('GET', '/api/graph', { host: '127.0.0.1:4747', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await ask('GET', '/api/graph', { host: '[::1]:4747' })).statusCode).toBe(200);
    expect((await ask('POST', `/api/topics/${topic}/skip`, { host: 'localhost:4747', origin: 'http://localhost:4747', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    // The development page runs on another port of this computer and proxies to Brain.
    expect((await ask('POST', `/api/topics/${topic}/skip`, { host: 'localhost:5173', origin: 'http://localhost:5173' })).statusCode).toBe(200);
    // The MCP client and the command line send no Origin at all.
    expect((await ask('POST', `/api/topics/${topic}/skip`, { host: '127.0.0.1:4747' })).statusCode).toBe(200);
    // A link to one of Brain's addresses, followed from another site: nothing changes, and the answer is the learner's.
    expect((await ask('GET', '/api/health', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).statusCode).toBe(200);
    for (const headers of [{ host: 'localhost:4747', origin: 'http://localhost:4747' }, { host: 'localhost:4747' }, {}]) (await server.app.injectWS('/ws', { headers })).terminate();
  });

  it('opened to the network on purpose (HOST), Brain is reached by its names there, and still not from another site', () => {
    const lan = { host: '192.168.1.20:4747' };
    expect(allowed('0.0.0.0', { method: 'GET', url: '/api/graph', headers: lan })).toBe(true);
    expect(allowed('127.0.0.1', { method: 'GET', url: '/api/graph', headers: lan })).toBe(false);
    expect(allowed('0.0.0.0', { method: 'POST', url: '/api/undo/1', headers: { ...lan, origin: 'http://192.168.1.20:4747' } })).toBe(true);
    expect(allowed('0.0.0.0', { method: 'POST', url: '/api/undo/1', headers: { ...lan, origin: 'https://elsewhere.example' } })).toBe(false);
    expect(allowed('0.0.0.0', { method: 'GET', url: '/ws', headers: { ...lan, origin: 'https://elsewhere.example' } })).toBe(false);
  });
});
