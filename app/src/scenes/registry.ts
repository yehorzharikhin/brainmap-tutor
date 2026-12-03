import type { SceneId } from '../lib/themes';
import type { Scene } from './types';

/**
 * ADR 0029: the built scenes, one line each (`<id>: () => import('./<id>')`). A scene listed here is offered in
 * the picker and drawn (it is `SCENES_READY`); the boot script in index.html gets the same list at build time
 * (`scenes-ready.mjs`). Each module loads only while its theme is active.
 */
export const SCENES: Partial<Record<SceneId, () => Promise<{ default: Scene }>>> = {
  paper: () => import('./paper'),
  mirrors: () => import('./mirrors'),
  space: () => import('./space'),
  sea: () => import('./sea'),
  grass: () => import('./grass'),
  wood: () => import('./wood'),
};

/** The scene module, loaded once, handed over when its own assets are made (`Scene.ready`). */
export function loadScene(id: SceneId): Promise<Scene> | null {
  const load = SCENES[id];
  return load ? load().then(async ({ default: scene }) => (await scene.ready?.(), scene)) : null;
}
