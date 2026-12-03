// Every package's vitest setup (ADR 0028): the feedback form is unreachable from tests. A request to its hosts is
// stopped here and in every process a test starts (through NODE_OPTIONS), and fails the test it happened in.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { takeFormHits } from './form-tripwire.mjs';

const preload = `--import=${new URL('./form-tripwire.mjs', import.meta.url).href}`;
if (!(process.env.NODE_OPTIONS ?? '').includes(preload)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${preload}`.trim();
process.env.BRAIN_FORM_TRIPWIRE_LOG ??= join(tmpdir(), `brain-form-tripwire-${process.pid}.log`);

afterEach(() => {
  const hits = takeFormHits();
  if (hits.length) throw new Error(`This test tried to reach the feedback form:\n${hits.join('\n')}`);
});
