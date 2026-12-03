import type { SceneId } from '../lib/themes';

/**
 * ADR 0029: the contract of an animated scene (the twin of a still theme, ADR 0026). One folder per scene,
 * `scenes/<id>/index.ts`, whose default export is a `Scene`; `scenes/registry.ts` lists it in one line. The
 * shape follows the design prototypes' `Proto.theme({...})` so a prototype ports almost line for line; the
 * ADR lists what differs. Everything here runs only while the scene is drawn: the module is loaded lazily.
 */

/** A scene's colours: the still twin's tokens (the canvas reads them through `readPalette`). */
export interface ScenePalette {
  bg: string;
  surface: string;
  ink: string;
  contour: string;
  pencil: string;
  accent: string;
  dark: boolean;
}

/** A value that may differ by motion level: blended by the eased level, never switched in a step. */
export type PerLevel = number | { low: number; high: number };

/** GLSL types a scene may declare as its own uniforms (`name[n]` arrays too, as `'vec4[12]'`). */
export type UniformType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'int' | 'sampler2D' | `${'float' | 'vec2' | 'vec3' | 'vec4'}[${number}]`;

/** A path an agent walks, in map units: `at(u)` for u in 0..1 gives the point, heading and turn from the curve itself. */
export interface ScenePath {
  length: number;
  closed?: boolean;
  at(u: number): { x: number; y: number; angle: number; turn: number };
}

/** One live agent (the runtime makes them; a scene may add its own fields, a trail or a state). */
export interface Agent {
  kind: string;
  /** The main fly-by (kind `flyby`): the only body drawn above the points and names. */
  main: boolean;
  id: number;
  seed: number;
  /** Scene seconds when it started. */
  start: number;
  /** Seconds since it started (continuous, from this frame's clock). */
  age: number;
  /** 0..1 along its path over `duration`; stays 1 while it lingers. */
  t: number;
  duration: number;
  /** Seconds it stays after t reaches 1 (its trail fading). */
  linger: number;
  /** The eased fade, 0..1: 1 s in at birth, 1 s out when its level no longer allows it. Multiply it into everything drawn. */
  alpha: number;
  leaving: boolean;
  path: ScenePath;
  /** Where it is now, if the scene's `frame` sets it (drives `uFlyPos` for the main fly-by). */
  pos: { x: number; y: number } | null;
  [own: string]: unknown;
}

/** How a kind appears: small agents only at Lively, and only during a visit (ADR 0029). */
export interface AgentRule {
  /** Seconds from one start to the next, while a visit lasts. */
  every: number;
  /** At most this many of the kind at once. */
  max: number;
}

export interface AgentKind {
  /** `'flyby'` is the main fly-by; its timing is the runtime's schedule (`schedule.ts`), never the scene's. */
  kind: string;
  /** Small agents: the Lively rule (`low` is ignored: nothing small at Calm). Unused for the main fly-by. */
  high?: AgentRule | null;
  low?: AgentRule | null;
  /** Seconds to walk its path, drawn between the two. */
  duration: [number, number];
  linger?: number;
  /** Its path; by default `api.path(seed)`, an S-curve across the window. */
  path?(api: SceneApi, seed: number, agent: Agent): ScenePath;
  /** The ground redraws every frame while one lives (it reads `uFly`/`uFlyPos` or its own uniforms). */
  ground?: boolean;
}

/**
 * What `drawAgent` and `drawBackdrop` get about the frame, in the scene's pixels: the camera of the map's default zoom
 * (centred where the map is), so a scene draws and moves things in pixels as designed and they keep their size on the
 * map as it zooms. The runtime draws each scene pixel `zoom` CSS px on screen (clamped, `ZOOM_MIN`..`ZOOM_MAX`).
 */
export interface SceneView {
  origin: { x: number; y: number };
  /** Scene px per map unit. */
  scale: number;
  width: number;
  height: number;
  /** Device pixels per scene pixel (in steps of √2 as the zoom changes). */
  dpr: number;
  /** CSS px per scene pixel. */
  zoom?: number;
  /** Scene seconds. */
  time: number;
  /** The eased level, 0 Calm .. 1 Lively. */
  level: number;
  palette: ScenePalette;
  toScreen(x: number, y: number): [number, number];
  toMap(sx: number, sy: number): [number, number];
}

export interface AgentView extends SceneView {
  agent: Agent;
  /** The same agent (prototype name). */
  fly: Agent;
  /** The layer under the points and names: shadows, trails, wakes, small agents. */
  under: CanvasRenderingContext2D;
  /** The names' boxes on this frame ([x0, y0, x1, y1], scene px), for an agent that passes behind them. */
  names: ReadonlyArray<readonly [number, number, number, number]>;
}

export interface BackdropView extends SceneView {
  /** Where the names are drawn ({kind, text, x, y: centre in scene px; w, h}), for washes under them. */
  labels: Array<{ kind: string; text: string; x: number; y: number; w: number; h: number }>;
}

/** A topic as a scene sees it (live: positions follow the map). */
export interface SceneTopic {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** 0 New .. 3 Mastered. */
  readonly level: number;
  /** Recall, 0..1. */
  readonly r: number;
  readonly fog: boolean;
  /** Its cluster. */
  readonly c: string;
  readonly edge: boolean;
}

export interface SceneMap {
  readonly topics: readonly SceneTopic[];
  readonly regions: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly r: number; readonly domainId: string }>;
}

/** The fields as the ground shader sees them, for agents that follow the land. */
export interface SceneField {
  /** [known land, covered ground] at a map point, bilinear. */
  at(x: number, y: number): [number, number];
  /** [known land, covered ground] exactly as the shader's `field()` (the cubic B-spline). */
  spline(x: number, y: number): [number, number];
  box(): { x: number; y: number; w: number; h: number };
  /** Counts every change to the fields (a dragged region re-stamps the land), for agents that follow the land as it is now. */
  readonly version: number;
  /** The known-land grid itself (`land[j * cols + i]` at gx + i * cell, gy + j * cell), for a scan of the whole field; null before the first draw. */
  grid(): { gx: number; gy: number; cols: number; rows: number; cell: number; land: Float32Array } | null;
}

/** What a scene may call (`init`, `frame`, `tap`, paths). */
export interface SceneApi {
  /** Scene seconds: runs only while the scene is live (visible, focused, on screen). */
  readonly time: number;
  /** Seconds since the last frame (0 while paused). */
  readonly dt: number;
  /** The target level. */
  readonly motion: 'low' | 'high';
  /** The eased level, 0 Calm .. 1 Lively (= `uMotion`). */
  readonly level: number;
  readonly agents: readonly Agent[];
  /** The newest main fly-by, if one is alive. */
  readonly fly: Agent | null;
  /**
   * The scene's camera (`SceneView`): the map point at its top-left, scene px per map unit, its window, device pixels per
   * scene pixel, `fit` (the map scale that fits the whole map), CSS px per scene pixel (`zoom`) and the real window's
   * size (CSS px, for a shader's `css` coordinates).
   */
  readonly cam: { origin: { x: number; y: number }; scale: number; width: number; height: number; dpr: number; fit: number; zoom?: number; screen?: { width: number; height: number } };
  readonly palette: ScenePalette;
  readonly map: SceneMap;
  readonly field: SceneField;
  toScreen(x: number, y: number): [number, number];
  toMap(sx: number, sy: number): [number, number];
  /** Sets one of the scene's own uniforms (declared in `uniforms`); the ground redraws. */
  set(name: string, value: number | number[]): void;
  /** Disturbs the ground around (x, y), map units; r, g 0..1, at full strength at both levels (a fly-by's marks are part of it). */
  stamp(x: number, y: number, radius: number, r: number, g: number, opts?: { add?: boolean; edge?: number }): void;
  /** The ground redraws every frame for the next `seconds`. */
  animate(seconds: number): void;
  /** An S-curve across the window, walked at an even speed. */
  path(seed: number): ScenePath;
  /** A path along the known-land iso line `level` from the point of it nearest (x, y) (null when none is near). */
  isoPath(level: number, x: number, y: number, opts?: { length?: number; step?: number; dir?: 1 | -1 }): ScenePath | null;
  /** A soft shadow of a polygon (local units), blurred once and stamped; never use `ctx.filter` in a frame. */
  softShadow(ctx: CanvasRenderingContext2D, shape: Array<[number, number]>, x: number, y: number, angle: number, scale: number, blurPx: number, alpha: number): void;
  /** Soft washes under the names, from `drawBackdrop`. */
  washLabels(ctx: CanvasRenderingContext2D, view: BackdropView, color: string, alpha: number, opts?: { pad?: number; feather?: number; kinds?: string[] }): void;
  /** `drawBackdrop` runs again on the next frame, though nothing it is told about has changed. */
  redrawBack(): void;
  /** A main fly-by now. */
  flyNow(): Agent | null;
}

export interface PointInfo {
  kind: 'speck' | 'ring' | 'dot';
  alpha: number;
  color: string;
  /** CSS px. */
  lineWidth: number;
  /** One of `spriteVariants`, from the topic's id (never changes). */
  variant: number;
  /** CSS px per map unit. */
  scale: number;
  palette: ScenePalette;
}

export interface Scene {
  id: SceneId;
  /**
   * GLSL defining `vec3 ground(vec2 map, vec2 css)` (map units; CSS px from the top-left): the opaque colour of
   * the ground. The prelude and helpers are `ground.ts` (ADR 0029). Budget ~6 texture reads, 3 `noise()` octaves.
   */
  fragment: string;
  /** Up to two colours of its own, as `uniform vec3 u<Name>`. */
  colors?: Record<string, string>;
  uniforms?: Record<string, UniformType>;
  /** Tiling textures made once, on a canvas or as raw pixels (declare each as a `sampler2D` uniform). */
  textures?: Record<string, () => TexImageSource>;
  /**
   * Resolves once the scene's own costly assets are made (a texture rasterised in a worker, say): the scene is handed
   * to the map only then, so its first frame never waits on them; until then the still twin shows.
   */
  ready?(): Promise<void>;
  /** Seconds for each disturbance channel to heal to 5%. */
  decay?: [number, number];
  /** How often the ground changes by itself (unset: every frame; 0: never). */
  stillHz?: PerLevel;
  /** The ground also redraws every frame the pointer moves (it reads `uPointer`). */
  pointerUniform?: boolean;
  /** The main fly-by (`kind: 'flyby'`) and the small agents. */
  agents?: AgentKind[];
  /** Name halo colour (default the ground's `bg`; null for none). */
  halo?: string | null;
  /** The thin halo every topic point gets in a scene, so no dot blends into the ground (default the palette's `bg`). */
  pointHalo?(palette: ScenePalette): string;
  /**
   * How much stronger than the app's each kind of point is stamped (default 1; the halo and the mark together, capped at
   * full strength): for a ground on which the app's faint specks would not read.
   */
  pointStrength?: Partial<Record<PointInfo['kind'], number>>;
  /**
   * An unknown topic's speck drawn straight on the map's canvas as plain paths (a stamp costs five times a disc, and
   * the specks are hundreds, every frame), for a scene whose specks must differ from the app's faint disc: map units
   * (`scale` CSS px per map unit); `alpha` the app's strength (0.24 in a dark theme, half that fogged). Keep it to a
   * fill or two. Unset: `drawPoint` (`speck`), or the app's.
   */
  drawSpeck?(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, color: string, scale: number): void;
  /** Points are drawn once per look and stamped (take randomness from `info.variant`). */
  spriteVariants?: number;

  init?(api: SceneApi): void;
  /** Each live frame: move things, `api.stamp`, `api.set`. */
  frame?(api: SceneApi, dt: number): void;
  /** The target level changed (nothing should change in a step: the eased level carries it). */
  motion?(api: SceneApi, level: 'low' | 'high'): void;
  /** A topic's point at (x, y) CSS px of radius `size`; return false for the app's own. Drawn on a sprite. */
  drawPoint?(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, info: PointInfo): boolean | void;
  /** One agent: its body on `ctx` (above the names, opaque, small: the main fly-by only), the rest on `view.under`. */
  drawAgent?(ctx: CanvasRenderingContext2D, agent: Agent, view: AgentView): void;
  /** Static drawing under the points, redrawn only when the view, the land or the names change. */
  drawBackdrop?(ctx: CanvasRenderingContext2D, view: BackdropView): void;
  /** A click on empty map, map units: a small answer (under a second, behind the topics). */
  tap?(api: SceneApi, x: number, y: number): void;
  /**
   * The quiet static page background the other screens get (Today, Learn, Settings): a tile of `size` CSS px,
   * drawn once, transparent where the still twin's ground shows through. Keep it faint: text sits on it.
   */
  backdrop?: { size: number; draw(ctx: CanvasRenderingContext2D, size: number, palette: ScenePalette): void };
}
