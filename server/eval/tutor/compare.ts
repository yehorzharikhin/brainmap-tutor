/**
 * S-288: blind pairwise judging, the main quality signal.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/compare.ts --a p8-f1 --b cut-x [--samples 2] [--modes balanced]
 *   pnpm --filter @brain/server exec tsx eval/tutor/compare.ts --a final-p8 --b final-8b --sessions
 *
 * Forced runs (default): two runs replayed on the same reference answered the
 * very same history at every point; a fixed judge (Opus, never the tutor's
 * model) sees each point's two replies side by side as "Reply 1" and "Reply
 * 2", the order drawn per point and flipped in the second sample, and scores
 * both on the turn rubric (1-5) plus a preference (-2..2). With `--sessions`
 * two free runs are compared session by session on the session rubric.
 *
 * Per mode: the mean difference (b - a) in rubric points and as a share of a's
 * score, a 95% interval from a bootstrap over scenarios (turns of one session
 * are not independent), the smallest change the comparison could detect
 * (80% power), the win rate, and the judge's own noise (sample 1 vs 2).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseVisual } from '@brain/core';
import { SCENARIOS } from './scenarios';
import { ask, hashRandom, helperUse, JUDGE_MODEL, pool, visible } from './helpers';
import { mean, NAMES, sd, quantile, type Mode, type SessionResult, MODES, CRITERIA } from './metrics';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
/** One or more "before" runs (comma-separated): with two, each point's difference is the mean over both, which halves the before side's noise. */
const aList = opt('--a')!.split(',');
const a = aList.join('+');
const b = opt('--b')!;
const samples = Number(opt('--samples') ?? 2);
const modes = (opt('--modes')?.split(',') as Mode[] | undefined) ?? MODES;
const judgeModel = opt('--judge-model') ?? JUDGE_MODEL;
const jobs = Number(opt('--jobs') ?? 6);
const bySession = args.includes('--sessions');
const scripted = args.includes('--scripted');

export const TURN_CRITERIA = ['correct', 'responsive', 'method', 'clarity', 'visuals', 'teaching'] as const;

const TURN_RUBRIC = `Score each reply on five criteria, 1 to 5:

1. correct: facts, maths, code and verdicts on the learner's answer are right. 5 no errors; 3 a minor slip that could mislead; 1 a wrong central claim or a wrong verdict.
2. responsive: it answers what the learner actually wrote: names what was right, catches the mistake precisely and repairs it with a targeted question or example; with a stuck learner, a graded hint (a nudge, not the answer); with an off-topic message, a brief answer or a parked one and a way back; with dictated (messy) answers, it reads past the form. 5 precise; 3 generic; 1 misses the point or calls a right answer wrong.
3. method: it follows the session mode and the context: learn = one idea at a time, active checks, one question at a time, the learner does the thinking; review = test recall before reteaching; quiz = test only, rising difficulty, no teaching until the end; practice = a ladder of problems with specific feedback. It uses what it was given (the learner's level, a skip request, earlier turns, earlier sessions). At the end point: the closing lines and the recorded session are honest (the level the learner showed, never a courtesy), misconceptions recorded, the note correct and compact. 5 textbook; 3 drifts once; 1 ignores the mode.
4. clarity: clear, well ordered and right-sized for the learning mode (Token-efficient: short and to the point; Balanced: normal; Max learning: richer, worked examples, pictures where they help). No restating the question or what the screen already shows; length is not a virtue. 5 easy and right-sized; 3 padded or cramped; 1 confusing.
5. visuals: the pictures fit the learning mode and the moment. Token-efficient: at most one visual, only when asked or when words cannot carry it. Balanced: up to two or three when each helps. Max learning: as many as genuinely help, the kinds that fit the idea (not always the biggest). A requested picture is given. Each picture must be drawable: one marked "could not be drawn" counts as a broken promise to the learner. 5 when no picture is needed and none is given. 1 a requested picture missing, a broken one, or pictures that add nothing.
6. teaching (the owner's principles): in a learning session the big picture comes first (what the idea is for and how it fits together), then the general case, then specific problems (problem-first belongs to practice sessions); the tutor thinks ahead (a picture or a clearer explanation before the known hard spot, not only after the learner is lost); when the learner is confused it rephrases from another angle, with a picture where one fits, and checks understanding with one short question (more of the same text is not a rephrasing). 5 all that applies at this point is done; 3 one is missed; 1 jumps into specifics without the picture of the whole, or answers confusion with the same explanation again.`;

interface Pair {
  scenario: string;
  mode: Mode;
  point: string;
  a: string;
  b: string;
}

/** A reply as the judge reads it: every visual spec kept, with the app's verdict when it cannot be drawn. */
function judged(text: string): string {
  return text.replace(/```visual[^\n]*\n([\s\S]*?)```/g, (block: string, body: string) => {
    const parsed = parseVisual(body.trim());
    return parsed.ok ? block : `${block}\n[app: this visual could not be drawn: ${parsed.error}]`;
  });
}

function load(label: string): SessionResult[] {
  return JSON.parse(readFileSync(join(here, 'runs', label, 'sessions.json'), 'utf8')) as SessionResult[];
}

interface Scores {
  r1: Record<string, number>;
  r2: Record<string, number>;
  prefer: number;
  why?: string;
}

async function judgeGroup(key: string, header: string, history: string, pairs: Pair[], sample: number): Promise<{ point: string; qa: Record<string, number>; qb: Record<string, number>; prefer: number }[]> {
  const flips = pairs.map((p) => (hashRandom(`${key}:${p.point}`) < 0.5) !== (sample % 2 === 1));
  const body = pairs.map((p, i) => `### Point ${p.point}\nReply 1:\n${judged(flips[i] ? p.b : p.a)}\n\nReply 2:\n${judged(flips[i] ? p.a : p.b)}`).join('\n\n');
  const criteria = bySession ? CRITERIA : TURN_CRITERIA;
  const system = bySession
    ? `You are a strict, consistent judge of one-to-one tutoring. You compare two whole sessions of the same scenario, blind. Score each with this rubric and nothing else:\n\n${readFileSync(join(here, 'RUBRIC.md'), 'utf8')}\n\nThen say which is better: prefer -2 (session 1 much better), -1, 0 (equal), 1, 2 (session 2 much better).`
    : `You are a strict, consistent judge of one-to-one tutoring. At each point of a conversation two candidate tutor replies answer exactly the same history; you do not know which system wrote which, and the order is random. ${TURN_RUBRIC}\n\nThen say which reply is better: prefer -2 (reply 1 much better), -1, 0 (equal), 1, 2 (reply 2 much better). Judge each point on its own.`;
  const shape = `{"points": [{"point": "<id>", "r1": {${criteria.map((c) => `"${c}": n`).join(', ')}}, "r2": {...}, "prefer": n, "why": "one short line"}]}`;
  const user = `${header}\n\n${history}\n\n${body}\n\nAnswer with one JSON object only, every point in order: ${shape}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = scripted ? JSON.stringify({ points: pairs.map((p) => ({ point: p.point, r1: Object.fromEntries(criteria.map((c) => [c, 3])), r2: Object.fromEntries(criteria.map((c) => [c, 3])), prefer: 0 })) }) : await ask(false, 'judge', judgeModel, system, user);
    try {
      const parsed = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? '') as { points: (Scores & { point: string })[] };
      const out = pairs.map((p, i) => {
        const s = parsed.points.find((x) => String(x.point) === p.point) ?? parsed.points[i];
        if (!s || criteria.some((c) => typeof s.r1?.[c] !== 'number' || typeof s.r2?.[c] !== 'number')) throw new Error('incomplete');
        return { point: p.point, qa: flips[i] ? s.r2 : s.r1, qb: flips[i] ? s.r1 : s.r2, prefer: (flips[i] ? -1 : 1) * Number(s.prefer ?? 0) };
      });
      return out;
    } catch {
      // asked again
    }
  }
  console.log(`judge gave no usable answer for ${key} (sample ${sample})`);
  return [];
}

function transcriptOf(r: SessionResult): string {
  let t = 0;
  let l = 0;
  return r.turns
    .map((turn) => (turn.role === 'learner' ? `[L${++l}] LEARNER: ${turn.text}` : `[T${t++}] TUTOR${turn.kind === 'kickoff' ? ' (first reply of the session)' : turn.kind === 'end' ? ' (the learner pressed End; closing lines, session record and note)' : ''}: ${visible(turn.text)}`))
    .join('\n\n');
}

/** A 95% interval of the mean of per-scenario means, by resampling scenarios (seeded). */
function bootstrap(groups: number[][]): { lo: number; hi: number; se: number } {
  const means: number[] = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2000; i++) {
    const pick = groups.map(() => groups[Math.floor(rnd() * groups.length)]!);
    means.push(mean(pick.flat()));
  }
  return { lo: quantile(means, 0.025), hi: quantile(means, 0.975), se: sd(means) };
}

async function main(): Promise<void> {
  const runB = load(b);
  const work: { key: string; header: string; history: string; pairs: Pair[] }[] = [];
  for (const [ai, label] of aList.entries()) for (const ra of load(label).filter((r) => modes.includes(r.mode))) {
    const rb = runB.find((r) => r.scenario === ra.scenario && r.mode === ra.mode);
    if (!rb) continue;
    const s = SCENARIOS.find((x) => x.id === ra.scenario)!;
    const header = `Learning mode: ${NAMES[ra.mode]}\nSession mode: ${s.mode}\nWhat the scenario tests: ${s.purpose}\nThe learner: ${s.learner}${s.style === 'voice' ? ' (answers by voice: messages are speech-to-text transcripts)' : ''}\nTopic and its levels:\n${ra.levels}`;
    const key = `${ra.scenario}:${ra.mode}`;
    const run = aList.length > 1 ? `${key}#${ai}` : key;
    if (bySession) {
      work.push({ key: run, header, history: 'Two whole sessions of this scenario follow (the learner is simulated, so their messages differ too). The session records are in the last tutor message of each.', pairs: [{ scenario: ra.scenario, mode: ra.mode, point: 'S', a: `SESSION:\n${transcriptOf(ra)}`, b: `SESSION:\n${transcriptOf(rb)}` }] });
      continue;
    }
    const ta = ra.turns.filter((t) => t.role === 'tutor');
    const tb = rb.turns.filter((t) => t.role === 'tutor');
    const pairs: Pair[] = ta.flatMap((t, i) => (tb[i] && !t.error && !tb[i]!.error ? [{ scenario: ra.scenario, mode: ra.mode, point: `T${i}`, a: t.candidate ?? t.text, b: tb[i]!.candidate ?? tb[i]!.text }] : []));
    work.push({ key: run, header, history: `The reference conversation (the history every candidate answers; [Tn] marks the reference tutor's reply at point Tn, which the candidates below replace):\n\n${transcriptOf(ra)}`, pairs });
  }
  const jobsList = work.flatMap((w) => Array.from({ length: samples }, (_, sample) => ({ ...w, sample })));
  const results = await pool(jobsList, jobs, async (w) => ({ key: w.key, sample: w.sample, scores: await judgeGroup(w.key, w.header, w.history, w.pairs, w.sample) }));

  const criteria = bySession ? [...CRITERIA] : [...TURN_CRITERIA];
  const q = (s: Record<string, number>) => mean(criteria.map((c) => s[c] ?? 0));
  const report: Record<string, unknown> = {};
  const lines: string[] = [`Pairwise ${bySession ? 'sessions' : 'turns'}: ${a} (a) vs ${b} (b), ${samples} judge samples, judge ${judgeModel}`, '', '| Mode | Points | a | b | b − a | % of a | 95% interval | Detectable (80%) | b preferred | Judge noise (sd) |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const mode of modes) {
    const keys = [...new Set(work.map((w) => w.key.replace(/#\d+$/, '')).filter((k) => k.endsWith(`:${mode}`)))];
    const byScenario: number[][] = [];
    const qa: number[] = [];
    const prefers: number[] = [];
    const noise: number[] = [];
    const perCriterion: Record<string, number[]> = Object.fromEntries(criteria.map((c) => [c, []]));
    for (const key of keys) {
      const rs = results.filter((r) => r.key.replace(/#\d+$/, '') === key);
      const points = [...new Set(rs.flatMap((r) => r.scores.map((s) => s.point)))];
      const diffs: number[] = [];
      for (const point of points) {
        const ss = rs.map((r) => r.scores.find((s) => s.point === point)).filter((s): s is NonNullable<typeof s> => Boolean(s));
        if (!ss.length) continue;
        diffs.push(mean(ss.map((s) => q(s.qb) - q(s.qa))));
        qa.push(mean(ss.map((s) => q(s.qa))));
        prefers.push(mean(ss.map((s) => s.prefer)));
        for (const c of criteria) perCriterion[c]!.push(mean(ss.map((s) => (s.qb[c] ?? 0) - (s.qa[c] ?? 0))));
        if (ss.length > 1) noise.push(q(ss[0]!.qb) - q(ss[0]!.qa) - (q(ss[1]!.qb) - q(ss[1]!.qa)));
      }
      if (diffs.length) byScenario.push(diffs);
    }
    const all = byScenario.flat();
    if (!all.length) continue;
    const base = mean(qa);
    const d = mean(all);
    const boot = bootstrap(byScenario);
    const detectable = (2.8 * boot.se) / (base || 1);
    const wins = prefers.filter((p) => p > 0).length;
    const losses = prefers.filter((p) => p < 0).length;
    report[mode] = { points: all.length, scenarios: byScenario.length, a: base, b: base + d, diff: d, relative: d / (base || 1), ci: [boot.lo, boot.hi], se: boot.se, detectable, prefer: mean(prefers), wins, losses, judgeNoiseSd: noise.length ? sd(noise) / Math.SQRT2 : null, criteria: Object.fromEntries(criteria.map((c) => [c, mean(perCriterion[c]!)])) };
    lines.push(`| ${NAMES[mode]} | ${all.length} | ${base.toFixed(2)} | ${(base + d).toFixed(2)} | ${d >= 0 ? '+' : ''}${d.toFixed(3)} | ${((100 * d) / (base || 1)).toFixed(1)}% | ${boot.lo.toFixed(3)} to ${boot.hi.toFixed(3)} | ±${(100 * detectable).toFixed(1)}% | ${wins}:${losses} (mean ${mean(prefers).toFixed(2)}) | ${noise.length ? (sd(noise) / Math.SQRT2).toFixed(2) : '-'} |`);
    lines.push(`|  | by criterion (b − a): ${criteria.map((c) => `${c} ${mean(perCriterion[c]!) >= 0 ? '+' : ''}${mean(perCriterion[c]!).toFixed(2)}`).join(', ')} | | | | | | | | |`);
  }
  lines.push('', `Judge: ${helperUse.judge.calls} calls, ${helperUse.judge.tokens} tokens.`);
  mkdirSync(join(here, 'results'), { recursive: true });
  const file = join(here, 'results', `compare-${a}-vs-${b}${bySession ? '-sessions' : ''}.json`);
  writeFileSync(file, JSON.stringify({ a, b, samples, judge: judgeModel, kind: bySession ? 'sessions' : 'turns', at: new Date().toISOString(), modes: report, raw: results }, null, 1));
  console.log(lines.join('\n'));
  console.log(`Wrote ${file}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
