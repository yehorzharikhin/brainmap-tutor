import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { scenesReady, withScenes } from '../scenes-ready.mjs';
import { isMotionLevel, PALETTES, SCENES_READY, sceneFor, THEMES, themeById, themeOf, type PaletteName, type SceneId, type ThemeId } from '../src/lib/themes';

const ALL_SCENES = THEMES.map((t) => t.scene.id);

// ADR 0026: six still themes (three palettes in two modes), each with an animated twin.

describe('themes', () => {
  it('pairs are symmetric: the same palette in the other mode', () => {
    for (const t of THEMES) {
      const pair = themeById(t.pair);
      expect(pair.pair).toBe(t.id);
      expect(pair.palette).toBe(t.palette);
      expect(pair.mode).not.toBe(t.mode);
    }
  });

  it('themeOf covers all six, one per palette and mode', () => {
    const ids = PALETTES.flatMap((p) => (['light', 'dark'] as const).map((m) => themeOf(m, p)));
    expect(new Set(ids.map((t) => t.id)).size).toBe(6);
    for (const t of ids) expect(themeOf(t.mode, t.palette)).toBe(t);
    expect(themeOf('dark', 'chart').id).toBe('warm-dark');
    expect(themeOf('light', 'earth').id).toBe('lime');
  });

  it('sceneFor gives the twin only when animated, motion is allowed and the scene is built', () => {
    expect(new Set(ALL_SCENES).size).toBe(6);
    for (const t of THEMES) {
      expect(sceneFor(t.id, true, false, ALL_SCENES)).toBe(t.scene.id);
      expect(sceneFor(t.id, true, true, ALL_SCENES)).toBeNull();
      expect(sceneFor(t.id, false, false, ALL_SCENES)).toBeNull();
      // Saved as animated but not built yet: the still theme.
      expect(sceneFor(t.id, true, false, [])).toBeNull();
      expect(sceneFor(t.id, true, false, ALL_SCENES.filter((id) => id !== t.scene.id))).toBeNull();
      // The default is the list of built scenes.
      expect(sceneFor(t.id, true, false)).toBe(SCENES_READY.includes(t.scene.id) ? t.scene.id : null);
    }
  });

  it('a motion level is low or high', () => {
    expect(isMotionLevel('low')).toBe(true);
    expect(isMotionLevel('high')).toBe(true);
    for (const v of [null, '', 'calm', 'HIGH', 1]) expect(isMotionLevel(v)).toBe(false);
  });

  // The boot script in index.html applies the same rule before first paint; it must agree with the store. Its list
  // of built scenes is written in at build time from the registry (ADR 0029, scenes-ready.mjs).
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const registry = readFileSync(new URL('../src/scenes/registry.ts', import.meta.url), 'utf8');
  const code = withScenes(html, scenesReady(registry)).match(/<script>([\s\S]*?)<\/script>/)![1]!;
  const READY = /ready = (\[[^\]]*\])/;

  it('the boot script gets the registry as its built scenes, the same as SCENES_READY', () => {
    expect(scenesReady(registry).sort()).toEqual([...SCENES_READY].sort());
    expect(SCENES_READY).toContain('paper');
    expect(SCENES_READY).toContain('mirrors');
    expect(SCENES_READY).toContain('grass');
    expect(SCENES_READY).toContain('sea');
    const listed = JSON.parse(code.match(READY)![1]!) as SceneId[];
    expect([...listed].sort()).toEqual([...SCENES_READY].sort());
  });

  // Run with today's list and with every scene built, so the scene and motion rule is checked either way.
  for (const ready of [SCENES_READY, ALL_SCENES])
    it(`the boot script sets the mode, palette, scene and motion as the store would (${ready.length} scenes built)`, () => {
      const boot = new Function('document', 'localStorage', 'window', 'matchMedia', code.replace(READY, `ready = ${JSON.stringify(ready)}`));
      for (const saved of [null, 'chart', 'graphite', 'earth', 'nonsense'])
        for (const mode of [null, 'light', 'dark'])
          for (const animated of [false, true])
            for (const reduced of [false, true])
              for (const motion of [null, 'low', 'high', 'nonsense']) {
                const root = { dataset: { theme: 'dark' } as Record<string, string> };
                const store: Record<string, string | null> = { 'brain.palette': saved, 'brain.theme': mode, 'brain.animated': animated ? '1' : null, 'brain.motion': motion };
                const mm = () => ({ matches: reduced });
                boot({ documentElement: root }, { getItem: (k: string) => store[k] ?? null }, { matchMedia: mm }, mm);
                const palette: PaletteName = saved === 'graphite' || saved === 'earth' ? saved : 'chart';
                const theme = themeOf(mode === 'light' ? 'light' : 'dark', palette);
                const scene = sceneFor(theme.id, animated, reduced, ready);
                expect(root.dataset.theme).toBe(theme.mode);
                expect(root.dataset.palette).toBe(palette === 'chart' ? undefined : palette);
                expect(root.dataset.scene).toBe(scene ?? undefined);
                expect(root.dataset.motion).toBe(scene ? (motion === 'low' ? 'low' : 'high') : undefined);
              }
    });
});

// The store, with just enough of a browser for it to load: no DOM library, a plain object for <html>.
describe('the store keeps the theme, the scene and the motion level on <html>', () => {
  const saved = new Map<string, string>();
  const root = { dataset: {} as Record<string, string | undefined>, style: { setProperty() {}, removeProperty() {} } };
  const load = async () => {
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
    vi.stubGlobal('location', { pathname: '/', search: '', protocol: 'http:', host: 'localhost' });
    vi.stubGlobal('history', { pushState() {}, replaceState() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.resetModules();
    return (await import('../src/lib/store')).useApp;
  };
  afterAll(() => vi.unstubAllGlobals());

  it('motion defaults to high, is saved, and setThemeId sets mode, palette and animation at once', async () => {
    saved.clear();
    // A theme whose scene is not built (every scene unbuilt here, as the twins are ported one by one).
    vi.doMock('../src/lib/themes', async (original) => {
      const themes = await original<typeof import('../src/lib/themes')>();
      return { ...themes, sceneFor: (id: ThemeId, animated: boolean, reduced: boolean) => themes.sceneFor(id, animated, reduced, []) };
    });
    const useApp = await load();
    expect(useApp.getState().motion).toBe('high');
    useApp.getState().setThemeId('lime', true);
    expect(useApp.getState()).toMatchObject({ theme: 'light', palette: 'earth', animated: true });
    expect(root.dataset).toMatchObject({ theme: 'light', palette: 'earth' });
    expect(Object.fromEntries(saved)).toMatchObject({ 'brain.theme': 'light', 'brain.palette': 'earth', 'brain.animated': '1' });
    // Its scene is not built: no scene, and so no motion level either.
    expect(root.dataset.scene).toBeUndefined();
    expect(root.dataset.motion).toBeUndefined();
    useApp.getState().setMotion('low');
    expect(saved.get('brain.motion')).toBe('low');
    expect(root.dataset.motion).toBeUndefined();
    useApp.getState().setThemeId('black', false);
    expect(useApp.getState()).toMatchObject({ theme: 'dark', palette: 'graphite', animated: false });
    expect(saved.get('brain.animated')).toBe('0');
    // A fresh load reads the saved motion level back.
    expect((await load()).getState().motion).toBe('low');
    vi.doUnmock('../src/lib/themes');
  });

  it('with the scene built, data-motion comes and goes with data-scene', async () => {
    saved.clear();
    vi.doMock('../src/lib/themes', async (original) => {
      const themes = await original<typeof import('../src/lib/themes')>();
      return { ...themes, sceneFor: (id: ThemeId, animated: boolean, reduced: boolean) => themes.sceneFor(id, animated, reduced, ALL_SCENES) };
    });
    const useApp = await load();
    useApp.getState().setThemeId('lime', true);
    expect(root.dataset).toMatchObject({ scene: 'grass', motion: 'high' });
    useApp.getState().setMotion('low');
    expect(root.dataset.motion).toBe('low');
    // The sun and moon keep the scene on: Brown's twin.
    useApp.getState().setTheme('dark');
    expect(root.dataset).toMatchObject({ scene: 'wood', motion: 'low' });
    useApp.getState().setThemeId('brown', false);
    expect(root.dataset.scene).toBeUndefined();
    expect(root.dataset.motion).toBeUndefined();
    vi.doUnmock('../src/lib/themes');
  });
});
