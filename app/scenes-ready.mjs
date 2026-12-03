// ADR 0029: the boot script in index.html applies the saved scene before first paint, so it needs the list of built
// scenes. That list is `src/scenes/registry.ts` (one line per scene); this plugin writes it into the page at build
// and dev time, so adding a scene never means editing index.html. The theme test checks both agree.
import { readFileSync } from 'node:fs';

/** The scene ids a registry source lists, as `  <id>: () => import('./<id>'),`. */
export function scenesReady(source) {
  return [...source.matchAll(/^\s+([a-z]+): \(\) => import\('\.\/([a-z]+)'\),?\s*$/gm)].filter((m) => m[1] === m[2]).map((m) => m[1]);
}

/** The page with the boot script's `ready = [...]` set to these ids. */
export function withScenes(html, ids) {
  return html.replace(/ready = \[[^\]]*\]/, `ready = ${JSON.stringify(ids)}`);
}

export default function scenesReadyPlugin() {
  const registry = new URL('./src/scenes/registry.ts', import.meta.url);
  return {
    name: 'brain-scenes-ready',
    transformIndexHtml: (html) => withScenes(html, scenesReady(readFileSync(registry, 'utf8'))),
  };
}
