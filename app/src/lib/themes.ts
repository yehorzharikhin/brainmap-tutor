import { SCENES } from '../scenes/registry';
import type { ThemeName } from './theme';

/**
 * ADR 0026: a theme is a palette in a mode, with an optional animated scene over it. The DOM carries
 * them as `data-palette`, `data-theme` (the mode) and `data-scene`. Pure data, no DOM.
 */
export type PaletteName = 'chart' | 'graphite' | 'earth';
export type ThemeId = 'warm-light' | 'warm-dark' | 'white' | 'black' | 'lime' | 'brown';
export type SceneId = 'paper' | 'space' | 'sea' | 'mirrors' | 'grass' | 'wood';
/** How much an animated scene moves: Calm (`low`) or Lively (`high`); carried as `data-motion` beside `data-scene`. */
export type MotionLevel = 'low' | 'high';

/**
 * The scenes that are built: those listed in `scenes/registry.ts` (ADR 0029). Only these are offered and drawn.
 * The boot script in index.html gets the same list at build time (`scenes-ready.mjs`; a test compares them).
 */
export const SCENES_READY: readonly SceneId[] = Object.keys(SCENES) as SceneId[];

export interface Theme {
  id: ThemeId;
  name: string;
  palette: PaletteName;
  mode: ThemeName;
  /** The other mode of the same palette (what the sun and moon switch to). */
  pair: ThemeId;
  /** The animated twin, drawn over this theme when motion is wanted and allowed. */
  scene: { id: SceneId; name: string };
}

export const PALETTES: readonly PaletteName[] = ['chart', 'graphite', 'earth'];

/** The default. */
const WARM_DARK: Theme = { id: 'warm-dark', name: 'Warm dark', palette: 'chart', mode: 'dark', pair: 'warm-light', scene: { id: 'space', name: 'Pencil space' } };

export const THEMES: readonly Theme[] = [
  { id: 'warm-light', name: 'Warm light', palette: 'chart', mode: 'light', pair: 'warm-dark', scene: { id: 'paper', name: 'Paper' } },
  WARM_DARK,
  { id: 'white', name: 'White', palette: 'graphite', mode: 'light', pair: 'black', scene: { id: 'sea', name: 'Sea' } },
  { id: 'black', name: 'Black', palette: 'graphite', mode: 'dark', pair: 'white', scene: { id: 'mirrors', name: 'Dark mirrors' } },
  { id: 'lime', name: 'Lime', palette: 'earth', mode: 'light', pair: 'brown', scene: { id: 'grass', name: 'Grass' } },
  { id: 'brown', name: 'Brown', palette: 'earth', mode: 'dark', pair: 'lime', scene: { id: 'wood', name: 'Wood' } },
];

export const isPalette = (value: unknown): value is PaletteName => PALETTES.includes(value as PaletteName);
export const isMotionLevel = (value: unknown): value is MotionLevel => value === 'low' || value === 'high';

export function themeById(id: ThemeId): Theme {
  return THEMES.find((t) => t.id === id) ?? WARM_DARK;
}

/** The theme a mode and a palette make. */
export function themeOf(mode: ThemeName, palette: PaletteName): Theme {
  return THEMES.find((t) => t.mode === mode && t.palette === palette) ?? WARM_DARK;
}

/**
 * The scene to draw over a theme: none unless animation is on, the system does not ask for less motion
 * and the scene is built (`ready`, by default `SCENES_READY`); otherwise the still theme shows.
 */
export function sceneFor(themeId: ThemeId, animated: boolean, reducedMotion: boolean, ready: readonly SceneId[] = SCENES_READY): SceneId | null {
  const scene = themeById(themeId).scene.id;
  return animated && !reducedMotion && ready.includes(scene) ? scene : null;
}
