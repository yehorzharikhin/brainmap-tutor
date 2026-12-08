import type { Provider } from '../types';
import { anthropicProvider } from './anthropic';
import { claudeCodeProvider, type ClaudeCodeOptions } from './claude-code';
import { codexProvider } from './codex';
import { cursorProvider } from './cursor';
import { geminiProvider } from './gemini';
import { geminiCliProvider } from './gemini-cli';
import { openaiProvider } from './openai';
import { scriptedProvider } from './scripted';

/**
 * The provider registry (ADR 0010, point 2). Order is the order shown in
 * Settings and the default choice: the first one that is ready.
 * To add one: implement `Provider` in this folder, add it here, add a
 * recorded-response test in `server/test/ai.test.ts`.
 */
export function providerRegistry(options: { claudeCode: ClaudeCodeOptions; testing: boolean }): Provider[] {
  // The subscriptions first (S-167, S-168): each runs the learner's own signed-in CLI from the same empty folder.
  const cli = { workDir: options.claudeCode.workDir, repoRoot: options.claudeCode.repoRoot, brainUrl: options.claudeCode.brainUrl };
  const list = [claudeCodeProvider(options.claudeCode), codexProvider({ ...cli, bin: process.env.BRAIN_CODEX_BIN }), cursorProvider({ ...cli, bin: process.env.BRAIN_CURSOR_BIN }), geminiCliProvider({ ...cli, bin: process.env.BRAIN_GEMINI_BIN }), anthropicProvider(), geminiProvider(), openaiProvider()];
  // Browser tests must never reach a real model: the scripted tutor comes first and is the default.
  return options.testing ? [scriptedProvider(), ...list] : list;
}
