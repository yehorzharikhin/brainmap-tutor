import type { Plugin } from 'vite';
export function scenesReady(source: string): string[];
export function withScenes(html: string, ids: readonly string[]): string;
export default function scenesReadyPlugin(): Plugin;
