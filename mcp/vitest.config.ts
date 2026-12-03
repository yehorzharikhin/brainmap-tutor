import { defineConfig } from 'vitest/config';

// The feedback form is unreachable from tests (ADR 0028): a request to its hosts fails the test.
export default defineConfig({ test: { setupFiles: ['../scripts/vitest-setup.mjs'] } });
