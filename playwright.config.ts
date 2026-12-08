import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from '@playwright/test';
import { FORM_HOSTS } from './scripts/form-tripwire.mjs';

/** `E2E_PORT` moves the test server off 4848, so two checkouts can run their browser tests side by side. */
const PORT = Number(process.env.E2E_PORT ?? 4848);
/** `E2E=own`: the pass on a brand-new learner's empty map (own.spec.ts). Otherwise everything else, on demo data. */
const own = process.env.E2E === 'own';
const data = own ? '.demo-data/e2e-own' : '.demo-data/e2e';
// ADR 0028: the feedback form is unreachable from browser tests. The test server loads the tripwire (any request to
// the form's hosts is stopped and logged in its data folder, which the teardown fails on), the browser cannot resolve
// those hosts, and the server is told it is not a learner's Brain. Imported here, the tripwire guards the runner too.
process.env.BRAIN_E2E_FORM_LOG = resolve(data, 'form-tripwire.log');
const tripwire = `--import=${pathToFileURL(resolve('scripts/form-tripwire.mjs')).href}`;

// Smoke tests run against the production build on demo data, so they never touch personal state.
/**
 * One Brain server for all of a run's workers. Tests that only read it (the axe checks, the WebGL fallback, the scenes)
 * run in `parallel`, on as many workers as the memory allows (`scripts/e2e.mjs` picks the number); tests that change
 * it (map edits, settings, the AI provider, a saved layout: tagged `@writes` where they sit among readers) run in
 * `serial` and `serial-writes`, one at a time, in a run of their own. The new learner's first map is a pass of its own
 * on an empty map (`E2E=own`). `pnpm test:e2e` runs the three runs one after the other.
 */
const PARALLEL = [/a11y\.spec\.ts$/, /relief-fallback\.spec\.ts$/, /scene(-[a-z]+)?\.spec\.ts$/];

export default defineConfig({
  testDir: 'e2e',
  projects: own
    ? [{ name: 'own', testMatch: 'own.spec.ts' }]
    : [
        { name: 'parallel', testMatch: PARALLEL, grepInvert: /@writes/, fullyParallel: true },
        { name: 'serial', testIgnore: [...PARALLEL, /own\.spec\.ts$/] },
        { name: 'serial-writes', testMatch: PARALLEL, grep: /@writes/ },
      ],
  timeout: 30_000,
  // The macOS and Windows runners are slower than a learner's computer (a map can take over 5 s to appear beside
  // parallel workers); they wait longer, never for something else.
  expect: { timeout: process.env.CI && process.platform !== 'linux' ? 15_000 : 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalTeardown: './e2e/form-tripwire.teardown.ts',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
    // A failed test leaves what it saw (test-results/, uploaded by the release and nightly runs).
    screenshot: 'only-on-failure',
    launchOptions: { args: [`--host-resolver-rules=${FORM_HOSTS.flatMap((h) => [`MAP ${h} ~NOTFOUND`, `MAP *.${h} ~NOTFOUND`]).join(', ')}`] },
  },
  webServer: {
    // Every run starts from a fresh demo learner.
    // No `rm -rf`: the key set also runs on Windows, whose shell has none.
    command: `node -e "require('fs').rmSync(process.argv[1], { recursive: true, force: true })" ${data} && pnpm brain --demo --no-open`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    // Sessions are never opened in a terminal during tests.
    env: { PORT: String(PORT), BRAIN_LAUNCH: 'off', BRAIN_DEMO_DATA: data, BRAIN_TEST_ROUTES: '1', BRAIN_CODEX_BIN: '/nonexistent/codex', BRAIN_CURSOR_BIN: '/nonexistent/agent', BRAIN_GEMINI_BIN: '/nonexistent/gemini', BRAIN_NO_FEEDBACK_FORM: '1', BRAIN_FORM_TRIPWIRE_LOG: process.env.BRAIN_E2E_FORM_LOG, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${tripwire}`.trim(), ...(own ? { BRAIN_MAP: 'own' } : {}) },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
