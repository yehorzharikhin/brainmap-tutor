import { useEffect, useRef, type RefObject } from 'react';
import type { SceneId } from '../lib/themes';
import type { Layers, SceneRuntime } from './runtime';

/**
 * ADR 0029: the map's side of a scene. It follows `data-scene` and `data-motion` on <html> (set by the store, ADR
 * 0026: only when animation is on, motion is not reduced and the scene is built), loads the runtime and the scene's
 * module only then, and tells the runtime when the map is on screen and the window has focus. `GraphCanvas` steps
 * the runtime every frame and hands it to paint.ts.
 */

let testing: Promise<boolean> | null = null;
/** The test hook (`window.__brainScene`) exists only in development and on a demo server with test routes. */
const withHook = () =>
  (testing ??= import.meta.env.DEV
    ? Promise.resolve(true)
    : fetch('/api/health')
        .then((r) => r.json() as Promise<{ testing?: boolean }>)
        .then((h) => h.testing === true)
        .catch(() => false));

const motionOf = (root: HTMLElement) => (root.dataset.motion === 'low' ? 'low' : 'high');

export function useScene(container: RefObject<HTMLElement | null>, layers: { [K in keyof Layers]: RefObject<HTMLCanvasElement | null> }, off: boolean): RefObject<SceneRuntime | null> {
  const runtime = useRef<SceneRuntime | null>(null);
  useEffect(() => {
    if (off) return;
    const root = document.documentElement;
    let wanted: string | null = null;
    let loading = 0;
    let onScreen = true;
    let focused = document.hasFocus();
    const stop = () => {
      runtime.current?.dispose();
      runtime.current = null;
    };
    const sync = () => {
      const id = (root.dataset.scene as SceneId | undefined) ?? null;
      if (id !== wanted) {
        wanted = id;
        stop();
        if (!id) return;
        const ticket = ++loading;
        void Promise.all([import('./runtime'), import('./registry').then((r) => r.loadScene(id)), withHook()]).then(([{ SceneRuntime }, scene, hook]) => {
          const under = layers.under.current, top = layers.top.current, back = layers.back.current;
          if (ticket !== loading || wanted !== id || !scene || !under || !top || !back) return;
          const rt = new SceneRuntime(scene, { under, top, back }, motionOf(root), hook);
          rt.onScreen = onScreen;
          rt.focused = focused;
          runtime.current = rt;
        });
      }
      runtime.current?.setMotion(motionOf(root));
    };
    const watch = new MutationObserver(sync);
    watch.observe(root, { attributes: true, attributeFilter: ['data-scene', 'data-motion'] });
    const seen = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1]!.isIntersecting;
      if (runtime.current) runtime.current.onScreen = onScreen;
    });
    if (container.current) seen.observe(container.current);
    const focus = () => {
      focused = document.hasFocus();
      if (runtime.current) runtime.current.focused = focused;
    };
    window.addEventListener('focus', focus);
    window.addEventListener('blur', focus);
    sync();
    return () => {
      loading++;
      watch.disconnect();
      seen.disconnect();
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', focus);
      stop();
    };
  }, [off, container, layers]);
  return runtime;
}
