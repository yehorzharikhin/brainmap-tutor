import { defineConfig, mergeConfig } from 'vitest/config';
import vite from './vite.config';

// The feedback form is unreachable from tests (ADR 0028): a request to its hosts fails the test.
export default mergeConfig(vite, defineConfig({ test: { setupFiles: ['../scripts/vitest-setup.mjs'] } }));
