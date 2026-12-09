import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix as posixPath } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CODEX_OVERRIDES, codexCandidates, codexLogin, codexModels, codexProvider } from '../src/ai/providers/codex';
import { geminiAuth, geminiCandidates, geminiCliProvider } from '../src/ai/providers/gemini-cli';
import { cursorCandidates, cursorModels, cursorProvider, cursorSignedIn, CURSOR_PERMISSIONS } from '../src/ai/providers/cursor';
import { THREAD_FRAME } from '../src/ai/providers/cli';
import type { ChatRequest, Delta } from '../src/ai/types';

/**
 * The subscription CLIs (S-167, S-168) with recorded responses: a fake binary
 * prints what the real one prints (from its documented output format) and
 * logs the arguments, working folder and environment it was started with.
 */

const repoRoot = join(import.meta.dirname, '..', '..');
const root = mkdtempSync(join(tmpdir(), 'brain-cli-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: 'S',
  context: 'C',
  thread: true,
  history: [{ role: 'assistant', content: 'earlier' }],
  user: 'hi',
  model: 'default',
  effort: 'low',
  tools: [],
  runTool: async () => ({ ok: false, text: 'no' }),
  signal: new AbortController().signal,
  ...over,
});

async function collect(iter: AsyncIterable<Delta>): Promise<Delta[]> {
  const out: Delta[] = [];
  for await (const d of iter) out.push(d);
  return out;
}

const textOf = (deltas: Delta[]) => deltas.flatMap((d) => (d.type === 'text' ? [d.text] : [])).join('');

/**
 * A fake CLI: `replies` maps the first argument (or `run` for a turn) to the
 * lines it prints, its stderr and exit code. Each start is logged as JSON.
 */
function fakeCli(name: string, replies: Record<string, { lines?: unknown[]; stdout?: string; stderr?: string; code?: number }>): { bin: string; calls(): { argv: string[]; cwd: string; env: Record<string, string | undefined>; stdin: string }[] } {
  const dir = mkdtempSync(join(root, `${name}-`));
  const bin = join(dir, name);
  const log = join(dir, 'calls.log');
  const script = `#!/usr/bin/env node
const fs = require('fs');
const replies = ${JSON.stringify(replies)};
const argv = process.argv.slice(2);
let stdin = '';
const done = () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, cwd: process.cwd(), stdin, env: { OPENAI_API_KEY: process.env.OPENAI_API_KEY, CODEX_API_KEY: process.env.CODEX_API_KEY, CURSOR_API_KEY: process.env.CURSOR_API_KEY, NO_OPEN_BROWSER: process.env.NO_OPEN_BROWSER, CODEX_HOME: process.env.CODEX_HOME, GEMINI_SYSTEM_MD: process.env.GEMINI_SYSTEM_MD, GEMINI_CLI_TRUST_WORKSPACE: process.env.GEMINI_CLI_TRUST_WORKSPACE } }) + '\\n');
  const key = replies[argv[0]] ? argv[0] : argv[0] + ' ' + argv[1] in replies ? argv[0] + ' ' + argv[1] : 'run';
  const r = replies[key] || replies.run;
  for (const l of r.lines || []) console.log(JSON.stringify(l));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code || 0;
};
if (process.stdin.isTTY) done(); else process.stdin.on('data', (d) => (stdin += d)).on('end', done);
`;
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

// Fake binaries are shebang scripts: POSIX only. Windows finds and runs the real CLIs (candidates tested below).
const posix = it.skipIf(process.platform === 'win32');

describe('cursor cli (S-168)', () => {
  // Recorded from the documented stream-json format with --stream-partial-output.
  const turn = [
    { type: 'system', subtype: 'init', apiKeySource: 'login', cwd: '/x', session_id: 's1', model: 'Composer 2.5', permissionMode: 'default' },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, session_id: 's1' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Hel' }] }, session_id: 's1', timestamp_ms: 1 },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'lo' }] }, session_id: 's1', timestamp_ms: 2 },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] }, session_id: 's1', timestamp_ms: 3, model_call_id: 'm1' },
    { type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { mcpToolCall: { args: { toolName: 'get_course_materials' } } }, session_id: 's1' },
    { type: 'tool_call', subtype: 'completed', call_id: 'c1', tool_call: { mcpToolCall: { args: { toolName: 'get_course_materials' }, result: { success: {} } } }, session_id: 's1' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'again' }] }, session_id: 's1', timestamp_ms: 4 },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello again' }] }, session_id: 's1' },
    { type: 'result', subtype: 'success', is_error: false, duration_ms: 900, result: 'Hello again', session_id: 's1', usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 1000, cacheWriteTokens: 0 } },
  ];

  posix('a turn: read-only ask mode in its own workspace, the prompt as AGENTS.md, partial text without the duplicate flushes, tool steps, usage', async () => {
    const cli = fakeCli('cursor-agent', { run: { lines: turn }, status: { stdout: 'Logged in as someone@example.com\n' } });
    const workDir = join(root, 'cursor-work');
    const provider = cursorProvider({ workDir, repoRoot, brainUrl: () => 'http://127.0.0.1:1', bin: cli.bin });
    process.env.CURSOR_API_KEY = 'must-not-pass';
    try {
      const out = await collect(provider.chat(request({ tools: [{ name: 'get_course_materials', description: 'd', inputSchema: {} }] }), {}));
      expect(textOf(out)).toBe('Hello\n\nagain');
      expect(out).toContainEqual({ type: 'tool', name: 'get_course_materials', phase: 'start' });
      expect(out).toContainEqual({ type: 'tool', name: 'get_course_materials', phase: 'end', ok: true });
      expect(out.at(-1)).toMatchObject({ type: 'usage', usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 1000 } });

      const [call] = cli.calls();
      const argv = call!.argv;
      expect(argv.slice(0, 6)).toEqual(['-p', '--output-format', 'stream-json', '--stream-partial-output', '--mode', 'ask']);
      expect(argv).toContain('--trust');
      expect(argv).toContain('--approve-mcps');
      expect(argv).not.toContain('--force');
      expect(argv).not.toContain('--yolo');
      // "default" leaves the model to the account.
      expect(argv).not.toContain('--model');
      const ws = argv[argv.indexOf('--workspace') + 1]!;
      // The same folder: on macOS the temp folder is a link (/var → /private/var), and a process reports the real one.
      expect(realpathSync(call!.cwd)).toBe(realpathSync(ws));
      expect(ws.startsWith(workDir)).toBe(true);
      expect(readFileSync(join(ws, 'AGENTS.md'), 'utf8')).toBe(`S\n\nC\n\n${THREAD_FRAME}`);
      expect(JSON.parse(readFileSync(join(ws, '.cursor', 'cli.json'), 'utf8'))).toEqual(CURSOR_PERMISSIONS);
      // Brain's MCP server, listing only the lookup tool.
      const mcp = JSON.parse(readFileSync(join(ws, '.cursor', 'mcp.json'), 'utf8'));
      expect(mcp.mcpServers.brain.env.BRAIN_TOOLS).toBe('get_course_materials');
      // The history and the message are the last argument; no key from the environment.
      expect(argv.at(-1)).toBe('You (tutor): earlier\n\nLearner: hi');
      expect(call!.env.CURSOR_API_KEY).toBeUndefined();
      expect(call!.env.NO_OPEN_BROWSER).toBe('1');

      // Without a lookup there is no MCP server; a chosen model is passed.
      await collect(provider.chat(request({ model: 'composer-2.5' }), {}));
      const second = cli.calls()[1]!.argv;
      expect(second).not.toContain('--approve-mcps');
      expect(second[second.indexOf('--model') + 1]).toBe('composer-2.5');
      expect(existsSync(join(ws, '.cursor', 'mcp.json'))).toBe(false);
    } finally {
      delete process.env.CURSOR_API_KEY;
    }
  });

  posix('long messages and pictures travel as files in the workspace; a build without partial output still answers', async () => {
    const cli = fakeCli('cursor-agent', { run: { lines: [turn[0], { type: 'result', subtype: 'success', is_error: false, result: 'Whole reply' }] } });
    const provider = cursorProvider({ workDir: join(root, 'cursor-long'), repoRoot, brainUrl: () => '', bin: cli.bin });
    const out = await collect(provider.chat(request({ history: [], user: 'x'.repeat(20_000), images: [{ mime: 'image/png', data: Buffer.from('png').toString('base64') }] }), {}));
    expect(textOf(out)).toBe('Whole reply');
    const argv = cli.calls()[0]!.argv;
    const ws = argv[argv.indexOf('--workspace') + 1]!;
    const file = /\.\/(message-[0-9a-f]+\.md)/.exec(argv.at(-1)!)![1]!;
    const message = readFileSync(join(ws, file), 'utf8');
    expect(message.startsWith(`Learner: ${'x'.repeat(20_000)}`)).toBe(true);
    const picture = /\.\/(image-[0-9a-f]+-1\.png)/.exec(message)![1]!;
    expect(readFileSync(join(ws, picture), 'utf8')).toBe('png');
  });

  posix('errors: a failed run says why in plain words; a signed-out CLI says how to sign in', async () => {
    const failing = fakeCli('cursor-agent', { run: { stderr: 'Error: Not authenticated. Run agent login.\n', code: 1 }, status: { stdout: 'Not logged in\n', code: 1 } });
    const provider = cursorProvider({ workDir: join(root, 'cursor-err'), repoRoot, brainUrl: () => '', bin: failing.bin });
    await expect(collect(provider.chat(request(), {}))).rejects.toThrow(/not signed in.*agent login/);
    expect(await provider.status({})).toMatchObject({ ready: false, cli: 'signed-out' });
    const missing = cursorProvider({ workDir: join(root, 'cursor-none'), repoRoot, brainUrl: () => '', bin: join(root, 'nope') });
    expect(await missing.status({})).toMatchObject({ ready: false, cli: 'missing' });
  });

  posix('status and models: signed in is ready; the account\'s models come after "default"', async () => {
    const cli = fakeCli('cursor-agent', { status: { stdout: '✓ Logged in as a@b.c\n' }, models: { stdout: 'Available models\n\nauto - Auto\ncomposer-2.5 - Composer 2.5 (current)\ngrok-4.7 - Grok 4.7\n' } });
    const provider = cursorProvider({ workDir: join(root, 'cursor-status'), repoRoot, brainUrl: () => '', bin: cli.bin });
    expect(await provider.status({})).toEqual({ ready: true, cli: 'ready', detail: expect.any(String) });
    // The app asks after every reply: the CLI is not started again for each (once in five minutes while signed in).
    const checks = () => cli.calls().filter((c) => c.argv[0] === 'status').length;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 4 * 60_000);
      expect(await provider.status({})).toMatchObject({ ready: true });
      expect(checks()).toBe(1);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      expect(await provider.status({})).toMatchObject({ ready: true });
      expect(checks()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
    expect(await provider.listModels!({}, new AbortController().signal)).toEqual(['default', 'auto', 'composer-2.5', 'grok-4.7']);
    expect(provider.subscription!.setup('win32').install).toContain('win32=true');
    expect(provider.subscription!.setup('linux').install).toBe('curl https://cursor.com/install -fsS | bash');
  });

  it('reads status and model lists loosely, and looks only in the installer\'s folders for a bare `agent`', () => {
    expect(cursorSignedIn({ code: 0, out: 'Logged in as a@b.c' })).toBe(true);
    expect(cursorSignedIn({ code: 1, out: 'Not logged in' })).toBe(false);
    expect(cursorSignedIn({ code: 0, out: 'Not authenticated' })).toBe(false);
    expect(cursorSignedIn({ code: 0, out: '{}' })).toBeNull();
    expect(cursorSignedIn(null)).toBeNull();
    expect(cursorModels('* auto\n  gpt-5.5: GPT 5.5\nhttps://x\nModels:')).toEqual(['auto', 'gpt-5.5']);
    const linux = cursorCandidates({ PATH: '/usr/bin' }, 'linux', '/home/b');
    expect(linux).toContain('/usr/bin/cursor-agent');
    expect(linux).toContain('/home/b/.local/bin/agent');
    expect(linux).not.toContain('/usr/bin/agent');
    const win = cursorCandidates({ Path: 'C:\\Tools', LOCALAPPDATA: 'C:\\Users\\b\\AppData\\Local' }, 'win32', 'C:\\Users\\b');
    expect(win).toEqual(expect.arrayContaining(['C:\\Tools\\cursor-agent.cmd', 'C:\\Users\\b\\AppData\\Local\\cursor-agent\\agent.cmd']));
  });
});


describe('codex cli (S-167)', () => {
  // Recorded from the documented `codex exec --json` events (codex-rs/exec/src/exec_events.rs).
  const turn = [
    { type: 'thread.started', thread_id: '0199a213-81c0-7800-8aa1-bbab2a035a53' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'thinking' } },
    { type: 'item.started', item: { id: 'item_1', type: 'mcp_tool_call', server: 'brain', tool: 'get_course_materials', arguments: {}, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_1', type: 'mcp_tool_call', server: 'brain', tool: 'get_course_materials', arguments: {}, status: 'completed', result: { content: [] } } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'Hello' } },
    { type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'again' } },
    { type: 'turn.completed', usage: { input_tokens: 1030, cached_input_tokens: 1000, cache_write_input_tokens: 0, output_tokens: 4, reasoning_output_tokens: 2 } },
  ];

  posix('a turn: read-only, ephemeral, none of the learner\'s config or hooks, the prompt replacing Codex\'s own, the message on stdin', async () => {
    const cli = fakeCli('codex', { run: { lines: turn }, 'login status': { stderr: 'Logged in using ChatGPT\n' } });
    const workDir = join(root, 'codex-work');
    const provider = codexProvider({ workDir, repoRoot, brainUrl: () => 'http://127.0.0.1:1', bin: cli.bin });
    process.env.OPENAI_API_KEY = 'must-not-pass';
    process.env.CODEX_API_KEY = 'must-not-pass';
    try {
      const out = await collect(provider.chat(request({ tools: [{ name: 'get_course_materials', description: 'd', inputSchema: {} }] }), {}));
      expect(textOf(out)).toBe('Hello\n\nagain');
      expect(out).toContainEqual({ type: 'tool', name: 'get_course_materials', phase: 'start' });
      expect(out).toContainEqual({ type: 'tool', name: 'get_course_materials', phase: 'end', ok: true });
      // Cached tokens are counted apart from fresh input; reasoning counts as output.
      expect(out.at(-1)).toMatchObject({ type: 'usage', usage: { inputTokens: 30, cacheReadTokens: 1000, outputTokens: 6 } });

      const call = cli.calls()[0]!;
      const argv = call.argv;
      expect(argv.slice(0, 8)).toEqual(['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules']);
      for (const value of CODEX_OVERRIDES) expect(argv).toContain(value);
      expect(argv).toContain('features.hooks=false');
      expect(argv).toContain('approval_policy="never"');
      // S-290: no coding tools, sub-agents, skills list or environment message for the tutor.
      for (const cut of ['features.shell_tool=false', 'agents.enabled=false', 'skills.include_instructions=false', 'include_environment_context=false', 'web_search="disabled"']) expect(argv).toContain(cut);
      expect(argv).toContain('model_reasoning_effort="low"');
      expect(argv).not.toContain('-m');
      expect(argv.at(-1)).toBe('-');
      expect(realpathSync(call.cwd)).toBe(realpathSync(argv[argv.indexOf('-C') + 1]!));
      expect(realpathSync(call.cwd).startsWith(realpathSync(workDir))).toBe(true);
      const instructions = argv.find((a) => a.startsWith('model_instructions_file='))!;
      expect(readFileSync(instructions.slice("model_instructions_file='".length, -1), 'utf8')).toBe(`S\n\nC\n\n${THREAD_FRAME}`);
      // Brain's MCP server with only the lookup, approved in advance.
      expect(argv.find((a) => a.startsWith('mcp_servers.brain.env='))).toContain("BRAIN_TOOLS='get_course_materials'");
      expect(argv).toContain('mcp_servers.brain.default_tools_approval_mode="approve"');
      // Codex waits for the lazily started server, so the first (only) request lists it.
      expect(argv).toContain('mcp_optional_startup_grace_ms=10000');
      expect(call.stdin).toBe('You (tutor): earlier\n\nLearner: hi');
      expect(call.env.OPENAI_API_KEY).toBeUndefined();
      expect(call.env.CODEX_API_KEY).toBeUndefined();

      // No lookup: no MCP server; a chosen model and a picture are passed.
      await collect(provider.chat(request({ model: 'gpt-6-luna', images: [{ mime: 'image/png', data: Buffer.from('png').toString('base64') }] }), {}));
      const second = cli.calls()[1]!.argv;
      expect(second.some((a) => a.startsWith('mcp_servers.') || a.startsWith('mcp_optional'))).toBe(false);
      expect(second[second.indexOf('-m') + 1]).toBe('gpt-6-luna');
      expect(readFileSync(second[second.indexOf('-i') + 1]!, 'utf8')).toBe('png');
    } finally {
      delete process.env.OPENAI_API_KEY;
      delete process.env.CODEX_API_KEY;
    }
  });

  posix('a plan that refuses replaced instructions gets them as AGENTS.md instead, from then on', async () => {
    const dir = mkdtempSync(join(root, 'codex-agents-'));
    const flag = join(dir, 'refused');
    const bin = join(dir, 'codex');
    const log = join(dir, 'argv.log');
    // Refuses the first run that replaces the instructions, answers every other.
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs'); const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
process.stdin.resume(); process.stdin.on('end', () => {
  if (argv.some((a) => a.startsWith('model_instructions_file=')) && !fs.existsSync(${JSON.stringify(flag)})) { fs.writeFileSync(${JSON.stringify(flag)}, ''); console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'Instructions are not valid' } })); process.exitCode = 1; return; }
  console.log(JSON.stringify(${JSON.stringify(turn[5])})); console.log(JSON.stringify(${JSON.stringify(turn[7])}));
});`);
    chmodSync(bin, 0o755);
    const provider = codexProvider({ workDir: join(root, 'codex-agents-work'), repoRoot, brainUrl: () => '', bin });
    expect(textOf(await collect(provider.chat(request(), {})))).toBe('Hello');
    await collect(provider.chat(request(), {}));
    const runs = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(runs).toHaveLength(3);
    const agentsRun = runs[1]!;
    expect(agentsRun.some((a) => a.startsWith('model_instructions_file='))).toBe(false);
    expect(readFileSync(join(agentsRun[agentsRun.indexOf('-C') + 1]!, 'AGENTS.md'), 'utf8')).toBe(`S\n\nC\n\n${THREAD_FRAME}`);
    expect(runs[2]!.some((a) => a.startsWith('model_instructions_file='))).toBe(false);
  });

  posix('errors and sign-in: plain words for a signed-out Codex, an API-key sign-in is ready with a warning', async () => {
    const out = fakeCli('codex', { run: { lines: [{ type: 'turn.started' }, { type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }], code: 1 }, 'login status': { stderr: 'Not logged in\n', code: 1 } });
    const provider = codexProvider({ workDir: join(root, 'codex-err'), repoRoot, brainUrl: () => '', bin: out.bin });
    await expect(collect(provider.chat(request(), {}))).rejects.toThrow(/not signed in.*codex login/);
    expect(await provider.status({})).toMatchObject({ ready: false, cli: 'signed-out' });
    const keyed = fakeCli('codex', { 'login status': { stderr: 'API key configured - sk-...abcd\n' } });
    expect(await codexProvider({ workDir: join(root, 'codex-key'), repoRoot, brainUrl: () => '', bin: keyed.bin }).status({})).toMatchObject({ ready: true, warning: expect.stringContaining('API key') });
    const signedIn = fakeCli('codex', { 'login status': { stderr: 'Logged in using ChatGPT\n' }, 'debug models': { stdout: JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }, { slug: 'gpt-6-luna', visibility: 'list' }, { slug: 'internal', visibility: 'hide' }] }) + '\n' } });
    const ready = codexProvider({ workDir: join(root, 'codex-ok'), repoRoot, brainUrl: () => '', bin: signedIn.bin });
    expect(await ready.status({})).toMatchObject({ ready: true, cli: 'ready' });
    expect(await ready.listModels!({}, new AbortController().signal)).toEqual(['default', 'gpt-6.2-sol', 'gpt-6-luna']);
    const missing = codexProvider({ workDir: join(root, 'codex-none'), repoRoot, brainUrl: () => '', bin: join(root, 'nope') });
    expect(await missing.status({})).toMatchObject({ ready: false, cli: 'missing' });
  });

  it('reads login status and the catalog; finds the native, Homebrew and npm installs', () => {
    expect(codexLogin({ code: 0, out: 'Logged in using ChatGPT' })).toBe('chatgpt');
    expect(codexLogin({ code: 1, out: 'Not logged in' })).toBe('none');
    expect(codexLogin({ code: 1, out: 'Error checking login status: x' })).toBe('none');
    expect(codexLogin(null)).toBeNull();
    expect(codexModels('not json')).toEqual([]);
    const win = codexCandidates({ Path: 'C:\\Tools', APPDATA: 'C:\\Users\\b\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\b\\AppData\\Local' }, 'win32', 'C:\\Users\\b');
    expect(win).toEqual(expect.arrayContaining(['C:\\Users\\b\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe', 'C:\\Users\\b\\AppData\\Roaming\\npm\\codex.cmd']));
    expect(codexCandidates({ PATH: '/usr/bin' }, 'darwin', '/Users/b')).toEqual(expect.arrayContaining(['/Users/b/.local/bin/codex', '/opt/homebrew/bin/codex']));
    // Only the ChatGPT extension's own copy (VS Code, Cursor...): found inside it, newest version first.
    const home = mkdtempSync(join(tmpdir(), 'brain-ext-'));
    for (const [editor, version] of [['.vscode', '26.1123.101703'], ['.vscode', '26.1201.41126'], ['.cursor', '26.900.1']] as const) {
      const bin = join(home, editor, 'extensions', `openai.chatgpt-${version}-linux-x64`, 'bin', 'linux-x86_64');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'codex'), '');
    }
    mkdirSync(join(home, '.vscode', 'extensions', 'openai.chatgpt-dummy'), { recursive: true });
    const found = codexCandidates({ PATH: '' }, 'linux', home).filter((c) => c.includes('extensions'));
    // Joined by the target OS's rules (posix for 'linux'), whatever this process runs on: the same on a Windows runner.
    expect(found).toEqual([
      posixPath.join(home, '.vscode', 'extensions', 'openai.chatgpt-26.1201.41126-linux-x64', 'bin', 'linux-x86_64', 'codex'),
      posixPath.join(home, '.vscode', 'extensions', 'openai.chatgpt-26.1123.101703-linux-x64', 'bin', 'linux-x86_64', 'codex'),
      posixPath.join(home, '.cursor', 'extensions', 'openai.chatgpt-26.900.1-linux-x64', 'bin', 'linux-x86_64', 'codex'),
    ]);
    rmSync(home, { recursive: true, force: true });
    const provider = codexProvider({ workDir: root, repoRoot, brainUrl: () => '' });
    expect(provider.subscription!.setup('win32').install).toContain('install.ps1');
    expect(provider.subscription!.setup('darwin').install).toBe('curl -fsSL https://chatgpt.com/codex/install.sh | sh');
  });
});

describe('Gemini CLI', () => {
  const home = (selected?: string) => {
    const dir = mkdtempSync(join(root, 'gemini-home-'));
    if (selected) {
      mkdirSync(join(dir, '.gemini'), { recursive: true });
      writeFileSync(join(dir, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: selected } } }));
    }
    return dir;
  };
  const RESULT = { type: 'result', timestamp: 't', status: 'success', stats: { total_tokens: 1300, input_tokens: 1200, output_tokens: 100, cached: 800, input: 400, duration_ms: 900, tool_calls: 1 } };

  posix('runs headless on the tutor prompt with Brain’s own settings: no built-in tools, no GEMINI.md, no extensions, only Brain’s MCP server', async () => {
    const fake = fakeCli('gemini', {
      run: {
        lines: [
          { type: 'init', timestamp: 't', session_id: 's', model: 'gemini-3.8-flash' },
          { type: 'message', timestamp: 't', role: 'user', content: 'hi' },
          { type: 'tool_use', timestamp: 't', tool_name: 'mcp_brain_search_topics', tool_id: 'c1', parameters: { query: 'bfs' } },
          { type: 'tool_result', timestamp: 't', tool_id: 'c1', status: 'success', output: '[]' },
          { type: 'message', timestamp: 't', role: 'assistant', content: 'Let us ', delta: true },
          { type: 'message', timestamp: 't', role: 'assistant', content: 'start.', delta: true },
          RESULT,
        ],
      },
    });
    const provider = geminiCliProvider({ workDir: join(root, 'gemini-work'), repoRoot, brainUrl: () => 'http://127.0.0.1:9', bin: fake.bin, home: home('oauth-personal') });
    const status = await provider.status({});
    expect(status).toMatchObject({ ready: true, cli: 'ready' });
    // A Google sign-in is ready, with Google's own warning beside it.
    expect(status.warning).toMatch(/suspended/);
    const lookup = { name: 'search_topics', description: 'd', inputSchema: {} } as unknown as ChatRequest['tools'][number];
    const out = await collect(provider.chat(request({ model: 'flash', tools: [lookup] }), {}));
    expect(textOf(out)).toBe('Let us start.');
    expect(out).toContainEqual({ type: 'tool', name: 'search_topics', phase: 'start' });
    expect(out).toContainEqual({ type: 'tool', name: 'search_topics', phase: 'end', ok: true });
    expect(out.at(-1)).toMatchObject({ type: 'usage', usage: { inputTokens: 400, cacheReadTokens: 800, outputTokens: 100 } });

    const call = fake.calls()[0]!;
    expect(call.argv).toEqual(['--output-format', 'stream-json', '--approval-mode', 'default', '--skip-trust', '--extensions', 'none', '--allowed-mcp-server-names', 'brain', '--model', 'flash', '--prompt', '']);
    expect(realpathSync(call.cwd).startsWith(realpathSync(join(root, 'gemini-work', 'gemini')))).toBe(true);
    // The conversation on stdin; the tutor prompt and its context replace Gemini's own.
    expect(call.stdin).toContain('You (tutor): earlier');
    expect(call.stdin.trim().endsWith('Learner: hi')).toBe(true);
    expect(readFileSync(call.env.GEMINI_SYSTEM_MD!, 'utf8')).toBe(`S\n\nC\n\n${THREAD_FRAME}`);
    expect(call.env.GEMINI_CLI_TRUST_WORKSPACE).toBe('true');
    const settings = JSON.parse(readFileSync(join(call.cwd, '.gemini', 'settings.json'), 'utf8'));
    expect(settings.tools.core).toEqual(['mcp_brain_search_topics']);
    expect(settings.tools.exclude).toEqual(expect.arrayContaining(['run_shell_command', 'write_file', 'google_web_search', 'web_fetch', 'read_file']));
    expect(settings.context.fileName).not.toBe('GEMINI.md');
    expect(settings.privacy.usageStatisticsEnabled).toBe(false);
    expect(settings.mcpServers.brain).toMatchObject({ trust: true, includeTools: ['search_topics'] });
    expect(settings.mcpServers.brain.env).toMatchObject({ BRAIN_URL: 'http://127.0.0.1:9', BRAIN_TOOLS: 'search_topics' });

    // Without a lookup there is no MCP server at all, and "default" leaves the model to the CLI.
    await collect(provider.chat(request(), {}));
    const plain = fake.calls()[1]!;
    expect(plain.argv).not.toContain('--model');
    expect(JSON.parse(readFileSync(join(plain.cwd, '.gemini', 'settings.json'), 'utf8'))).toMatchObject({ mcpServers: {}, tools: { core: [] } });
    expect(plain.cwd).not.toBe(call.cwd);
  });

  posix('pictures go in the workspace and are named with @ in the message', async () => {
    const fake = fakeCli('gemini', { run: { lines: [{ type: 'message', role: 'assistant', content: 'A cat.' }, RESULT] } });
    const provider = geminiCliProvider({ workDir: join(root, 'gemini-pics'), repoRoot, brainUrl: () => '', bin: fake.bin, home: home('oauth-personal') });
    await collect(provider.chat(request({ images: [{ mime: 'image/png', data: Buffer.from('png').toString('base64') }] }), {}));
    const call = fake.calls()[0]!;
    const named = /@(images\/[\w-]+\.png)/.exec(call.stdin)?.[1];
    expect(named).toBeTruthy();
    expect(readFileSync(join(call.cwd, named!), 'utf8')).toBe('png');
  });

  it('reads the sign-in from its settings, and finds a missing CLI and the installs', async () => {
    expect(geminiAuth(home('oauth-personal'), {})).toBe('google');
    expect(geminiAuth(home('gemini-api-key'), {})).toBe('api-key');
    expect(geminiAuth(home('vertex-ai'), {})).toBe('vertex');
    expect(geminiAuth(home(), {})).toBe('none');
    expect(geminiAuth(home(), { GEMINI_API_KEY: 'k' })).toBe('api-key');
    const old = home();
    mkdirSync(join(old, '.gemini'));
    writeFileSync(join(old, '.gemini', 'oauth_creds.json'), '{}');
    expect(geminiAuth(old, {})).toBe('google');

    const signedOut = geminiCliProvider({ workDir: join(root, 'gemini-out'), repoRoot, brainUrl: () => '', bin: fakeCli('gemini', { run: {} }).bin, home: home() });
    expect(await signedOut.status({})).toMatchObject({ ready: false, cli: 'signed-out' });
    const keyed = geminiCliProvider({ workDir: join(root, 'gemini-key'), repoRoot, brainUrl: () => '', bin: fakeCli('gemini', { run: {} }).bin, home: home('gemini-api-key') });
    const keyStatus = await keyed.status({});
    expect(keyStatus).toMatchObject({ ready: true, cli: 'ready' });
    expect(keyStatus.warning).toBeUndefined();

    const missing = geminiCliProvider({ workDir: join(root, 'gemini-m'), repoRoot, brainUrl: () => '', bin: join(root, 'nope', 'gemini') });
    expect(await missing.status({})).toMatchObject({ ready: false, cli: 'missing' });
    expect(geminiCandidates({ PATH: '/usr/bin' }, 'darwin', '/Users/b')).toEqual(expect.arrayContaining(['/usr/bin/gemini', '/opt/homebrew/bin/gemini', '/Users/b/.npm-global/bin/gemini']));
    expect(geminiCandidates({ Path: 'C:\\Tools', APPDATA: 'C:\\Users\\b\\AppData\\Roaming' }, 'win32', 'C:\\Users\\b')).toEqual(expect.arrayContaining(['C:\\Users\\b\\AppData\\Roaming\\npm\\gemini.cmd']));
  });

  posix('names a sign-in failure and a reached limit in plain words', async () => {
    const auth = fakeCli('gemini', { run: { stderr: 'Please set an Auth method in your settings.json', code: 41 } });
    await expect(collect(geminiCliProvider({ workDir: join(root, 'gemini-a'), repoRoot, brainUrl: () => '', bin: auth.bin, home: home('oauth-personal') }).chat(request(), {}))).rejects.toThrow(/not signed in/);
    const quota = fakeCli('gemini', { run: { lines: [{ type: 'error', severity: 'error', message: 'Quota exceeded for quota metric' }, { type: 'result', status: 'error', error: { type: 'api', message: 'RESOURCE_EXHAUSTED' } }], code: 1 } });
    await expect(collect(geminiCliProvider({ workDir: join(root, 'gemini-q'), repoRoot, brainUrl: () => '', bin: quota.bin, home: home('oauth-personal') }).chat(request(), {}))).rejects.toThrow(/limit is reached/);
  });
});
