/**
 * S-288: the blind pairs as they look in Brain. Each side's transcript is
 * loaded into a demo Brain as a real Learn thread, and every tutor reply is
 * screenshotted as the app draws it (Markdown, formulas, visuals); `blind.ts
 * --shots <dir>` then lays the pairs out side by side with these pictures.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/blind-shots.ts --out <dir> [--port 4861]
 *
 * Reads the pairs from `runs/blind-key.json` (written by `blind.ts`). Needs the
 * built app (`pnpm build`). Writes `<dir>/p<pair>-<A|B>-t<n>.jpg` and
 * `<dir>/shots.json` (which reply each picture is).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { chromium } from '@playwright/test';
import type { SessionResult } from './metrics';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
const repoRoot = join(here, '..', '..', '..');
const out = opt('--out')!;
const port = Number(opt('--port') ?? 4861);
const base = `http://127.0.0.1:${port}`;
const key = JSON.parse(readFileSync(join(here, 'runs', 'blind-key.json'), 'utf8')) as { pair: number; scenario: string; mode: string; X: string; Y: string }[];
const load = (label: string) => JSON.parse(readFileSync(join(here, 'runs', label, 'sessions.json'), 'utf8')) as SessionResult[];

async function main(): Promise<void> {
  mkdirSync(out, { recursive: true });
  const data = mkdtempSync(join(tmpdir(), 'brain-blind-'));
  const server = spawn('pnpm', ['brain', '--demo', '--no-open'], { cwd: repoRoot, env: { ...process.env, PORT: String(port), BRAIN_LAUNCH: 'off', BRAIN_DEMO_DATA: data, BRAIN_NO_FEEDBACK_FORM: '1', BRAIN_NO_UPDATE_CHECK: '1' }, stdio: 'ignore', detached: true });
  const stop = () => {
    try {
      process.kill(-server.pid!, 'SIGTERM');
    } catch {
      // already gone
    }
  };
  try {
    for (let i = 0; i < 120; i++) {
      if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const dbFile = readdirSync(data).find((f) => f.endsWith('.db'));
    if (!dbFile) throw new Error('No demo database.');
    const db = new Database(join(data, dbFile));
    const browser = await chromium.launch();
    // Tall enough that no reply scrolls, so the bar and the composer never cover one.
    const page = await browser.newPage({ viewport: { width: 1280, height: 9000 }, deviceScaleFactor: 1.5 });
    await page.goto(`${base}/settings`);
    await page.getByRole('radio', { name: 'Warm light' }).click();
    const shots: Record<string, { learner: string[]; tutor: string[] }> = {};
    for (const k of key) {
      for (const [side, label] of [['A', k.X], ['B', k.Y]] as const) {
        const session = load(label).find((s) => s.scenario === k.scenario && s.mode === k.mode)!;
        const { id } = (await (await fetch(`${base}/api/threads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topicId: session.topicId }) })).json()) as { id: string };
        const insert = db.prepare('insert into thread_messages (thread_id, role, content, meta, created_at) values (?, ?, ?, ?, ?)');
        let t = Date.parse('2026-11-30T10:00:00Z');
        const at = () => new Date((t += 60_000)).toISOString();
        insert.run(id, 'event', 'Session', JSON.stringify({}), at());
        const learner: string[] = [];
        let tutorCount = 0;
        for (const turn of session.turns) {
          if (turn.role === 'learner') {
            learner.push(turn.text);
            insert.run(id, 'user', turn.text, JSON.stringify({}), at());
          } else {
            if (turn.kind === 'end') insert.run(id, 'user', 'End the session.', JSON.stringify({ hidden: true }), at());
            insert.run(id, 'assistant', turn.text, JSON.stringify({}), at());
            tutorCount++;
          }
        }
        db.prepare('update threads set updated_at = ? where id = ?').run(at(), id);
        await page.goto(`${base}/learn?topic=${session.topicId}`);
        const replies = page.locator('.msg-tutor');
        await replies.nth(tutorCount - 1).waitFor({ timeout: 30_000 });
        // Formulas and visuals draw after the text; give them a moment.
        await page.waitForTimeout(1500);
        // Anything pinned to the window (the top bar, the composer) stays out of the pictures.
        await page.evaluate(`for (const el of document.querySelectorAll('body *')) { const pos = getComputedStyle(el).position; if (pos === 'fixed' || pos === 'sticky') el.style.visibility = 'hidden'; }`);
        const files: string[] = [];
        for (let i = 0; i < tutorCount; i++) {
          const file = `p${k.pair}-${side}-t${i}.jpg`;
          const box = (await replies.nth(i).boundingBox())!;
          await page.screenshot({ path: join(out, file), type: 'jpeg', quality: 82, fullPage: true, clip: { x: Math.max(0, box.x - 20), y: Math.max(0, box.y - 12), width: box.width + 40, height: box.height + 24 } });
          files.push(file);
        }
        shots[`${k.pair}-${side}`] = { learner, tutor: files };
        // One thread per topic: delete it before the other side of the pair.
        await fetch(`${base}/api/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });
        console.log(`pair ${k.pair} ${side}: ${files.length} replies`);
      }
    }
    writeFileSync(join(out, 'shots.json'), JSON.stringify(shots, null, 1));
    await browser.close();
    db.close();
  } finally {
    stop();
    rmSync(data, { recursive: true, force: true });
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
