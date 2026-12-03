# 0028. The feedback form is unreachable from tests, CI and scripts

- Date: 2026-11-29
- Status: Accepted

## Context
Send feedback (S-214) posts the learner's words and diagnostics to the
author's Google Form, whose link is `feedback.json` in the data folder (until S-316 a tracked file). When the link
was set (f7445b9), the server read it in every process, tests included:
`server/test/help.test.ts` posted "The map jumps when I zoom." (browser
"TestBrowser 1.0") and "No diagnostics please" to the real form, from CI on
Linux, macOS and Windows and from local runs, until 92511ed shut the form for
the demo, `VITEST` and `BRAIN_TEST_ROUTES`. That guard was a deny-list on the
build options: a CI job on a non-demo Brain (the smoke test), a script that
drives a real Brain with a headless browser, or a test runner it did not name
would still post.

## Decision
- **Allow-list at the one sender.** `postToForm` (`server/src/routes-help.ts`)
  makes no request unless `formShut` finds nothing: the server was started by
  the learner's launcher (`learnerRun`, set only by `scripts/brain.ts`, so
  `buildServer` in a test never qualifies), on the learner's own data (not the
  demo, not the sandbox), and no mark of a test, CI or script is set (`CI`,
  `GITHUB_ACTIONS`, `VITEST`, Playwright's worker marks, `NODE_ENV=test`,
  `BRAIN_TEST_ROUTES`, `BRAIN_NO_FEEDBACK_FORM`, `BRAIN_FORM_TRIPWIRE`, ...).
  A browser driven by a program (`navigator.webdriver`, a headless user agent)
  is refused per request. A refusal answers `sent: null` with `notSent` (why);
  the feedback is still saved locally and offered as a GitHub draft.
- **A tripwire in every test setup.** `scripts/form-tripwire.mjs` stops any
  request to the form's hosts (docs.google.com, forms.gle, goo.gl,
  forms.google.com) through fetch, http(s) and sockets, and logs it. It runs
  in every package's vitest setup (`scripts/vitest-setup.mjs`, which fails the
  test and passes the tripwire to child processes through `NODE_OPTIONS`), in
  the Playwright test server (its log fails the run in the global teardown;
  the browser cannot resolve those hosts) and in `scripts/smoke.mjs` and the
  Brains it starts.
- Tests that exercise Send use a stand-in link and a stand-in post, and prove
  both sides: a CI-like environment makes no request, a real learner's run
  builds the right one.
- Nobody submits to or opens the real form from a test, a script, an agent or
  a manual check (CLAUDE.md). Reading its responses sheet
  (`scripts/feedback.mjs pull`) is allowed: it never posts.

## Consequences
- A real learner's Brain (`node brain.mjs`, `scripts/restart-brain.mjs` on
  4747) still sends. `pnpm dev` (`server/src/main.ts`) does not: a developer
  run is not a learner's.
- A new test runner or CI with a mark not listed is still stopped twice: it
  never sets `learnerRun`, and the tripwire stops the request.
