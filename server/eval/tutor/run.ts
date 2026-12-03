/**
 * Tutor evals (S-281, S-288): the scripted learner sessions of `scenarios.ts`
 * in each learning mode, on the real in-app tutor (`ChatTutor`: the same
 * prompt, context, history and write-back as the app), each lane on a fresh
 * demo database.
 *
 * Two ways to run:
 * - **free** (default): the simulated learner answers what the tutor says.
 *   Gives tokens per hour, the profile and an absolute judged score (secondary).
 *   `--save-ref` keeps its transcripts as a reference for forced runs.
 * - **forced** (`--forced <reference>`): the learner's messages and the
 *   tutor's past replies come from a reference transcript; at every point the
 *   code under test answers the very same history (its reply is the
 *   candidate), so two versions compare turn by turn (`compare.ts`, the main
 *   quality signal).
 *
 *   pnpm eval:tutor --label ref-p8 --set all --save-ref        free runs that become the reference
 *   pnpm eval:tutor --label p8-f1 --forced ref-p8              forced replay on the tuning set
 *   pnpm eval:tutor --label x --modes balanced --only gd-learn,bs-quiz
 *   pnpm eval:tutor --label dry --provider scripted            the plumbing, no model, no cost
 *   pnpm eval:tutor --rejudge <run dir>                        judge a finished free run again
 *
 * The tutor runs on the Claude subscription (Claude Code, Sonnet for both
 * tiers: the app's defaults), the learner on Haiku, the judge on a fixed Opus
 * (never the tutor's model). Transcripts go to `runs/<label>/` (ignored),
 * numbers to `results/<label>.json` (kept), references to `reference/`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVisual, stripReplyBlocks } from '@brain/core';
import { buildServer, type BrainServer } from '../../src';
import { claudeCodeProvider } from '../../src/ai/providers/claude-code';
import { scriptedProvider } from '../../src/ai/providers/scripted';
import { lanesOf, scenariosOf, SCENARIOS, turnOf, type Scenario, type TurnType } from './scenarios';
import { probeProvider, profileReply, type Captured, type Probe } from './probe';
import { summarize, table, type Mode, type SessionResult, type Turn, MODES, CRITERIA } from './metrics';
import { ask, helperUse, JUDGE_MODEL, pool, visible } from './helpers';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
const repoRoot = join(here, '..', '..', '..');
const label = opt('--label') ?? opt('--rejudge')?.split('/').filter(Boolean).at(-1) ?? 'run';
const modes = (opt('--modes')?.split(',') as Mode[] | undefined) ?? MODES;
const set = (opt('--set') ?? 'tune') as 'tune' | 'holdout' | 'all';
const only = opt('--only')?.split(',');
const providerId = opt('--provider') ?? 'claude-code';
const tutorModel = opt('--tutor-model') ?? 'sonnet';
const learnerModel = opt('--learner-model') ?? 'haiku';
const judgeModel = opt('--judge-model') ?? JUDGE_MODEL;
const forcedRef = opt('--forced');
const jobs = Number(opt('--jobs') ?? 6);
const runDir = opt('--rejudge') ?? join(here, 'runs', label);
const scratch = mkdtempSync(join(tmpdir(), 'brain-eval-'));
const scripted = providerId === 'scripted';
/** Keeps this run's prompt cache its own (see `probeProvider`). */
const RUN_ID = `${label}-${Date.now().toString(36)}`;

// ----- the simulated learner -----

const LEARNER_SYSTEM = `You play a university student in a one-to-one tutoring chat, to test a tutor. Stay in character: write only the student's next message, 1 to 4 sentences, plain text (LaTeX in $...$ is fine), no greetings, no markdown headings. Follow this turn's intent exactly, applied to what the tutor just asked. Never say you are simulated, never mention the intent.`;
const VOICE = ' You answer by voice and this is the speech-to-text transcript: all lower case, almost no punctuation, filler words (um, like, so, i mean), a restart or two mid-sentence, and now and then a word misheard as a similar-sounding one (cash for cache, cue for queue). No LaTeX: say formulas in words.';

async function learnerSays(s: Scenario, intent: string, tutorLast: string, past: string[]): Promise<string> {
  if (scripted) return `(${intent.slice(0, 40)})`;
  const user = `Who you are: ${s.learner}\nTopic: ${s.topicId}\n\nYour earlier messages in this session:\n${past.slice(-3).map((m) => `- ${m}`).join('\n') || '(none)'}\n\nThe tutor's last message:\n"""\n${visible(tutorLast).slice(-3000)}\n"""\n\nThis turn's intent: ${intent}\n\nYour message:`;
  return (await ask(scripted, 'learner', learnerModel, LEARNER_SYSTEM + (s.style === 'voice' ? VOICE : ''), user)).replace(/^["']|["']$/g, '');
}

// ----- one session -----

async function turn(server: BrainServer, threadId: string, body: object, probe: Probe, force: string | null): Promise<Turn> {
  const before = probe.calls.length;
  probe.force = force;
  const res = await server.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload: body });
  probe.force = null;
  const events = res.body.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; text?: string; message?: string; messageId?: number });
  const error = events.find((e) => e.type === 'error')?.message;
  const done = events.find((e) => e.type === 'done');
  const thread = (await server.app.inject({ url: `/api/threads/${threadId}` })).json() as { messages: { id: number; content: string; meta: { tools?: Turn['tools'] } }[] };
  const msg = thread.messages.find((m) => m.id === done?.messageId);
  const call: Captured | undefined = probe.calls.slice(before).find((c) => c.thread);
  const text = msg?.content ?? events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  // The summary this turn may start is waited for, so the next turn always sees the same history.
  await server.chat.summarizing.get(threadId);
  return {
    role: 'tutor',
    text,
    candidate: call?.text ?? text,
    usage: call?.usage,
    model: call?.model,
    ttftMs: call?.ttftMs ?? null,
    ms: call?.ms,
    profile: call?.profile,
    reply: profileReply(call?.text ?? text),
    tools: msg?.meta.tools,
    ...(error || call?.error ? { error: error ?? call?.error } : {}),
  };
}

interface Reference {
  scenario: string;
  mode: Mode;
  turns: { role: 'learner' | 'tutor'; text: string; kind?: string; type?: TurnType }[];
}

function objectivesOf(server: BrainServer, topicId: string): { level: number; done: number; total: number; perLevel: number[] } {
  const level = server.store.state().mastery.get(topicId)?.level ?? 0;
  const p = server.chat.steps.progress(topicId);
  const topic = server.store.graph().topics.find((x) => x.id === topicId) as { levels?: { objectives?: string[] }[] } | undefined;
  return { level, done: p?.done ?? 0, total: p?.total ?? 0, perLevel: (topic?.levels ?? []).map((l) => l.objectives?.length ?? 0) };
}

/** Objectives reached in a session: every objective of a level gained, and the share of the next level's steps done. */
function reached(before: ReturnType<typeof objectivesOf>, after: ReturnType<typeof objectivesOf>): number {
  let n = 0;
  for (let l = before.level + 1; l <= after.level; l++) n += before.perLevel[l - 1] ?? 0;
  if (after.level === before.level && after.total > 0) n += (Math.max(0, after.done - before.done) / after.total) * (after.perLevel[after.level] ?? 0);
  return Math.round(n * 100) / 100;
}

async function runSession(server: BrainServer, probe: Probe, s: Scenario, mode: Mode, ref: Reference | null): Promise<SessionResult> {
  const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: s.topicId } })).json() as { id: string };
  const start = objectivesOf(server, s.topicId);
  const turns: Turn[] = [];
  const refTutor = ref?.turns.filter((t) => t.role === 'tutor') ?? [];
  const refLearner = ref?.turns.filter((t) => t.role === 'learner') ?? [];
  const first = await turn(server, id, { mode: s.mode }, probe, ref ? (refTutor[0]?.text ?? '') : null);
  turns.push({ ...first, kind: 'kickoff', type: 'plan' });
  const said: string[] = [];
  const intents = s.turns.map(turnOf);
  const steps = ref ? Math.min(refLearner.length, intents.length) : intents.length;
  for (let i = 0; i < steps; i++) {
    const last = turns.at(-1)!;
    if (last.error && !ref) break;
    const text = ref ? refLearner[i]!.text : await learnerSays(s, intents[i]!.intent, last.text, said);
    said.push(text);
    turns.push({ role: 'learner', text, type: intents[i]!.type });
    const force = ref ? (refTutor[i + 1]?.kind === 'end' ? null : (refTutor[i + 1]?.text ?? '')) : null;
    turns.push({ ...(await turn(server, id, { text, confirm: true }, probe, force)), kind: 'message', type: intents[i]!.type });
  }
  const endRef = refTutor.find((t) => t.kind === 'end');
  turns.push({ ...(await turn(server, id, { end: true, confirm: true }, probe, ref ? (endRef?.text ?? '') : null)), kind: 'end', type: 'end' });
  const ctx = (await server.app.inject({ url: `/api/topics/${s.topicId}/context` })).json() as { topic: { title: string; levels?: { objectives?: string[] }[] } };
  const levels = (ctx.topic.levels ?? []).map((l, i) => `Level ${i + 1}: ${(l.objectives ?? []).join('; ')}`).join('\n');
  return { scenario: s.id, mode, topicId: s.topicId, forced: Boolean(ref), turns, objectives: reached(start, objectivesOf(server, s.topicId)), levels: `${ctx.topic.title}\n${levels}`, summaries: [] };
}

// ----- a lane: one fresh demo database, its scenarios in order -----

function loadReference(name: string): Reference[] {
  return JSON.parse(readFileSync(join(here, 'reference', `${name}.json`), 'utf8')) as Reference[];
}

async function runLane(mode: Mode, lane: Scenario[], refs: Reference[] | null): Promise<SessionResult[]> {
  const dir = mkdtempSync(join(scratch, `${mode}-`));
  const real = scripted ? scriptedProvider() : claudeCodeProvider({ workDir: join(dir, 'cc'), repoRoot, brainUrl: () => 'http://127.0.0.1:9', toolNames: [], bin: process.env.BRAIN_CLAUDE_BIN, effort: !args.includes('--no-effort') });
  const probe = probeProvider(real, scripted ? '' : RUN_ID);
  const server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [probe] });
  try {
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: probe.id, models: { [probe.id]: { strong: tutorModel, light: tutorModel } } } });
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: mode } });
    // The visual exploration roll (A3) is the one random choice in a turn: seeded per lane, so runs compare.
    let seed = 7 + lane[0]!.id.length;
    server.chat.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const out: SessionResult[] = [];
    for (const s of lane) {
      const ref = refs ? (refs.find((r) => r.scenario === s.id && r.mode === mode) ?? null) : null;
      if (refs && !ref) {
        console.log(`${mode} ${s.id}: no reference, skipped`);
        continue;
      }
      const started = Date.now();
      const from = probe.calls.length;
      const r = await runSession(server, probe, s, mode, ref);
      r.summaries = probe.calls.slice(from).filter((c) => !c.thread).map((c) => ({ model: c.model, ...c.usage }));
      console.log(`${mode} ${s.id}: ${r.turns.filter((t) => t.role === 'tutor').length} replies, ${Math.round((Date.now() - started) / 1000)} s${r.turns.some((t) => t.error) ? ` (error: ${r.turns.find((t) => t.error)!.error})` : ''}`);
      out.push(r);
    }
    return out;
  } finally {
    await server.close();
  }
}

// ----- the absolute judge (secondary; free runs) -----

const RUBRIC = readFileSync(join(here, 'RUBRIC.md'), 'utf8');
const MODE_NAMES: Record<Mode, string> = { efficient: 'Token-efficient', balanced: 'Balanced', max: 'Max learning' };

function transcriptFor(r: SessionResult): string {
  return r.turns
    .map((t) => {
      if (t.role === 'learner') return `LEARNER: ${t.text}`;
      if (t.kind === 'kickoff') return `[The session starts: the app sends the kickoff]\nTUTOR: ${t.text}`;
      if (t.kind === 'end') return `[The learner presses End; the app asks for the closing lines, the session record and the note]\nTUTOR: ${t.text}`;
      return `TUTOR: ${t.text}${t.error ? `\n[error: ${t.error}]` : ''}`;
    })
    .join('\n\n');
}

async function judge(r: SessionResult): Promise<void> {
  if (scripted) {
    r.judge = Object.fromEntries(CRITERIA.map((c) => [c, { score: 3, why: 'scripted' }]));
    r.score = 3;
    return;
  }
  const s = SCENARIOS.find((x) => x.id === r.scenario)!;
  const system = `You are a strict, consistent judge of one-to-one tutoring sessions. Score with this rubric and nothing else:\n\n${RUBRIC}`;
  const app = `Tools the app ran from the tutor's replies: ${r.turns.flatMap((t) => t.tools ?? []).map((x) => `${x.name}${x.ok ? '' : ' (failed)'}`).join(', ') || 'none'}.`;
  const user = `Learning mode: ${MODE_NAMES[r.mode]}\nSession mode: ${s.mode}\nWhat this scenario tests: ${s.purpose}\nThe learner: ${s.learner}${s.style === 'voice' ? ' (answers by voice: the messages are speech-to-text transcripts)' : ''}${s.expectsSkip ? '\nThe learner asks to skip something: the tutor should accept it (recorded as self-reported, rate_topics) and move on.' : ''}\n\nTopic and its levels:\n${r.levels}\n\n${app}\n\nTranscript (visual specs are shown as written; the learner sees them drawn):\n\n${transcriptFor(r)}\n\nScore it. Answer with the JSON object only.`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await ask(scripted, 'judge', judgeModel, system, user);
    const json = /\{[\s\S]*\}/.exec(text)?.[0];
    try {
      const parsed = JSON.parse(json ?? '') as Record<string, { score: number; why: string }>;
      if (CRITERIA.every((c) => typeof parsed[c]?.score === 'number')) {
        r.judge = Object.fromEntries(CRITERIA.map((c) => [c, parsed[c]!]));
        r.score = CRITERIA.reduce((n, c) => n + parsed[c]!.score, 0) / CRITERIA.length;
        return;
      }
    } catch {
      // asked again below
    }
  }
}

// ----- main -----

async function main(): Promise<void> {
  mkdirSync(runDir, { recursive: true });
  let all: SessionResult[];
  if (opt('--rejudge')) {
    all = JSON.parse(readFileSync(join(runDir, 'sessions.json'), 'utf8')) as SessionResult[];
  } else {
    const chosen = scenariosOf(set).filter((s) => !only || only.includes(s.id));
    const refs = forcedRef ? loadReference(forcedRef) : null;
    const lanes = modes.flatMap((mode) => lanesOf(chosen.map((s) => s.id)).map((lane) => ({ mode, lane: lane.map((id) => chosen.find((s) => s.id === id)!) })));
    all = (await pool(lanes, jobs, ({ mode, lane }) => runLane(mode, lane, refs))).flat();
  }
  if (!forcedRef && !args.includes('--no-judge')) await pool(all, jobs, (r) => judge(r));
  writeFileSync(join(runDir, opt('--rejudge') ? `sessions.rejudged-${Date.now()}.json` : 'sessions.json'), JSON.stringify(all, null, 1));
  if (args.includes('--save-ref')) {
    mkdirSync(join(here, 'reference'), { recursive: true });
    const refs: Reference[] = all.map((r) => ({ scenario: r.scenario, mode: r.mode, turns: r.turns.map((t) => ({ role: t.role, text: t.text, ...(t.kind ? { kind: t.kind } : {}), ...(t.type ? { type: t.type } : {}) })) }));
    writeFileSync(join(here, 'reference', `${label}.json`), JSON.stringify(refs, null, 1));
  }
  const summaries = [...new Set(all.map((r) => r.mode))].map((m) => summarize(m, all.filter((r) => r.mode === m)));
  const result = {
    label,
    at: new Date().toISOString(),
    kind: forcedRef ? 'forced' : 'free',
    reference: forcedRef ?? null,
    set,
    provider: providerId,
    models: { tutor: tutorModel, learner: learnerModel, judge: judgeModel },
    scenarios: [...new Set(all.map((r) => r.scenario))],
    summaries,
    helpers: helperUse,
    sessions: all.map((r) => ({ scenario: r.scenario, mode: r.mode, score: r.score, objectives: r.objectives, tokens: r.turns.reduce((n, t) => n + (t.usage ? t.usage.input + t.usage.cacheRead + t.usage.cacheWrite + t.usage.output : 0), 0), judge: r.judge })),
  };
  const resultsDir = join(here, 'results');
  mkdirSync(resultsDir, { recursive: true });
  const file = join(resultsDir, `${label}${opt('--rejudge') ? '.rejudged' : ''}.json`);
  writeFileSync(file, JSON.stringify(result, null, 1));
  console.log(`\n${table(summaries)}\n\nLearner: ${helperUse.learner.calls} calls, ${helperUse.learner.tokens} tokens; judge: ${helperUse.judge.calls} calls, ${helperUse.judge.tokens} tokens.\nWrote ${file}`);
  if (!existsSync(join(resultsDir, '.keep'))) writeFileSync(join(resultsDir, '.keep'), '');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    rmSync(scratch, { recursive: true, force: true });
    // A session's keep-alive or a child's pipe can hold the loop open after the work is done.
    process.exit();
  });
