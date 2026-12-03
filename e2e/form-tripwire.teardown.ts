import { existsSync, readFileSync } from 'node:fs';

/** ADR 0028: a browser test run fails when its server tried to reach the feedback form (the tripwire's log). */
export default function formTripwireTeardown(): void {
  const log = process.env.BRAIN_E2E_FORM_LOG;
  const hits = log && existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
  if (hits) throw new Error(`The browser tests' server tried to reach the feedback form:\n${hits}`);
}
