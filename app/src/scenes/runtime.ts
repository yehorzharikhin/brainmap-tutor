import type { GraphModel } from '../graph/model';
import type { PointLook } from '../graph/paint';
import { CELL, type HeightField } from '../graph/relief';
import type { Palette } from '../lib/theme';
import { softShadow, washLabels } from './draw';
import { SceneGround, type GroundState, type Stamp } from './ground';
import { AGENT_FADE, FlybySchedule, Level, perLevel, VisitSchedule, type Motion } from './schedule';
import type { Agent, AgentKind, AgentView, BackdropView, PointInfo, Scene, SceneApi, SceneMap, ScenePalette, ScenePath, SceneTopic, SceneView } from './types';

/**
 * ADR 0029: one animated scene running on the map. `GraphCanvas` calls `step` at the start of each of the map's
 * frames (the map redraws every frame); the runtime keeps the scene clock, the eased motion level, the schedule
 * and the agents, draws the under and top layers, and hands paint.ts the ground (`ground`, drawn by `GlRelief`)
 * and the points' look (`look`). The clock runs only while the scene is live: the tab visible, the window
 * focused, the map on screen.
 */

/** What the map gives the runtime each frame. */
export interface SceneFrame {
  origin: { x: number; y: number };
  scale: number;
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  model: GraphModel;
  /** Where the names are now (CSS px boxes). */
  labels: () => ReadonlyArray<{ kind: string; text: string; box: [number, number, number, number] }>;
}

export interface Layers {
  /** Under the points and names: shadows, trails, small agents. */
  under: HTMLCanvasElement;
  /** Above them: the main fly-by's body only. */
  top: HTMLCanvasElement;
  /** Under the under layer: a scene's static `drawBackdrop`. */
  back: HTMLCanvasElement;
}

interface KindState extends AgentKind {
  main: boolean;
  next: number;
}

const TAU = Math.PI * 2;
/** Seconds before a fly-by or a visit that the agents' layers are shown. */
const LAYERS_EARLY = 1.5;
/**
 * Frames each of the agents' layers is drawn on, shown, when they are warmed. A canvas the compositor shows takes a
 * new buffer of its full size every frame it changes until its pool holds as many as are in flight (three or four),
 * and each costs the GPU 7-23 ms at 3706x2162 (1853x1081 at 2x): two layers starting at once lost one or two frames
 * at a fly-by's start. Warmed on frames that show nothing (after start, after a resize, and 1.5 s before each agent,
 * since Chrome gives a buffer or two back while a layer is hidden), an agent's first frames make none.
 */
const WARM_FRAMES = 6;
/** Frames the map's size and pixel ratio must hold before the layers are warmed again at it (a resize in progress waits). */
const WARM_SETTLE = 20;
/** Neighbouring sizes and strengths to try, nearest first. */
const NEAR = [0, -1, 1, -2, 2, -3, 3];
const KINDS: ReadonlyArray<PointInfo['kind']> = ['speck', 'ring', 'dot'];

/** One look drawn once: its canvas and the radius it was drawn at (CSS px). */
interface Sprite {
  canvas: HTMLCanvasElement;
  size: number;
}

/**
 * Agents and effects live in map space: at the map's default zoom (`home`, the fit the map opens at) they look as
 * designed, zoomed in they grow and zoomed out they shrink, like the topics. Their size follows the zoom only between
 * these factors (never a speck, never huge at the closest zoom); their paths and positions follow it exactly.
 */
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 3;
/**
 * The scene's window (the default view's, or the real one when that is wider: zoomed out, a new agent still comes in
 * from beyond the screen's edge) is at most this many times the real one across, in the scene's pixels, which bounds
 * what a planner scans.
 */
const SPAN_MAX = 2.5;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const idHash = (id: string) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
};

export class SceneRuntime implements GroundState {
  readonly id: string;
  readonly ground: SceneGround;
  readonly look: PointLook;
  /** The scene stepped aside (no GPU, or the GPU failed): the still twin shows. */
  failed = false;
  /** Set by the host: the map is on screen. */
  onScreen = true;
  /** Set by the host: the window has focus. */
  focused = typeof document === 'undefined' ? true : document.hasFocus();

  time = 0;
  dt = 0;
  palette: ScenePalette = { bg: '#000', surface: '#000', ink: '#fff', contour: '#fff', pencil: '#888', accent: '#f80', dark: true };
  fly: { t: number; x: number; y: number } | null = null;
  pointer = { x: -1e6, y: -1e6 };
  uniforms = new Map<string, number[]>();
  healUntil = -1;
  field: HeightField | null = null;

  private motion: Motion;
  private eased: Level;
  private flyby: FlybySchedule;
  private visits: VisitSchedule;
  private kinds: KindState[];
  private agents: Agent[] = [];
  private seq = 0;
  private stamps: Stamp[] = [];
  private busyUntil = -1;
  private last = 0;
  /** Tests: each live frame advances exactly this many scene seconds instead of the wall clock's (null: the wall clock). */
  private testDt: number | null = null;
  private started = false;
  private frames = 0;
  private uniformsDirty = true;
  private pointerMoved = false;
  private stillTick = 0;
  private stillClock = 0;
  private layersDrawn = false;
  /**
   * The layers' size in device pixels (`w x h`), how many frames in a row it has held, how many frames in a row the
   * layers were drawn on, the size they were warmed at, and the frames of a warm-up still to draw.
   */
  private layerKey = '';
  private layerFrames = 0;
  private drawnRun = 0;
  private warmedKey = '';
  private warming = 0;
  /** The layers were shown ahead of an agent last frame (`LAYERS_EARLY`). */
  private early = false;
  private backKey = '';
  /** Scene seconds until which the agents' layers stay shown after `warmLayers` (the test hook's `warm`). */
  private warmUntil = -1;
  private frozen = false;
  /** The test hook's `hold`: the schedule starts no main fly-by. */
  private held = false;
  /** The map's camera, as the map draws (CSS px). */
  private cam = { origin: { x: 0, y: 0 }, scale: 1, width: 0, height: 0, dpr: 1, fit: 1 };
  /** The scale the map opens at (its fit of every region), the zoom agents are designed at. */
  private home = 0;
  /**
   * The camera the scene sees (`api.cam`, every view): the default zoom's, centred where the map's is, so every number
   * a scene draws or plans with in pixels is a map distance. Its pixels are `zoom` CSS px each, its window `off` CSS px
   * from the map's top-left (`zoomOf`).
   */
  private vcam = { origin: { x: 0, y: 0 }, scale: 1, width: 0, height: 0, dpr: 1, fit: 1, zoom: 1, screen: { width: 0, height: 0 } };
  private zoom = 1;
  private off = { x: 0, y: 0 };
  private model: GraphModel | null = null;
  private map: SceneMap = { topics: [], regions: [] };
  private sprites = new Map<number, Sprite | null>();
  private spriteDpr = 1;
  /** Kinds of point the scene leaves to the app. */
  private declined = [false, false, false];
  private variants = new Map<string, number>();
  private budget = 8;
  private api: SceneApi;
  private taps = 0;

  constructor(
    readonly scene: Scene,
    private layers: Layers,
    motion: Motion,
    private testing = false,
  ) {
    this.id = scene.id;
    this.motion = motion;
    this.eased = new Level(motion);
    this.flyby = new FlybySchedule(motion);
    this.visits = new VisitSchedule();
    const main = (scene.agents ?? []).find((k) => k.kind === 'flyby');
    this.kinds = (scene.agents ?? []).map((k) => ({ ...k, main: k === main, next: 0 }));
    this.ground = new SceneGround(scene, this);
    this.api = this.makeApi();
    const self = this;
    this.look = {
      get halo() {
        return scene.pointHalo ? scene.pointHalo(self.palette) : self.palette.bg;
      },
      point: (ctx, id, kind, x, y, r, alpha, color, lineWidth, haloR, haloAlpha, scale, dpr) => this.point(ctx, id, kind, x, y, r, alpha, color, lineWidth, haloR, haloAlpha, scale, dpr),
    };
    if (testing) this.installHook();
  }

  // ---------------------------------------------------------------- the clock and the frame

  /** The scene's clock runs: visible, focused, on screen, not failed. */
  get live(): boolean {
    return !this.failed && !this.frozen && this.onScreen && this.focused && !(typeof document !== 'undefined' && document.hidden);
  }

  get level(): number {
    return this.eased.value;
  }

  /** The names' halo (paint.ts `Lettering`): the scene's, or the ground's colour; null for none. */
  get halo(): string | null {
    return this.scene.halo === undefined ? this.palette.bg : this.scene.halo;
  }

  /** Called at the start of every map frame, before the ground is drawn. */
  step(f: SceneFrame): void {
    if (this.failed) return;
    const now = performance.now();
    const live = this.live;
    this.dt = live && this.testDt !== null ? this.testDt : live && this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
    this.last = live ? now : 0;
    this.time += this.dt;
    this.frames++;
    this.budget = 8;
    this.cam.origin = f.origin;
    this.cam.scale = f.scale;
    this.cam.dpr = f.dpr;
    if (f.width !== this.cam.width || f.height !== this.cam.height || f.model !== this.model) {
      this.cam.width = f.width;
      this.cam.height = f.height;
      if (f.model !== this.model) this.setModel(f.model);
      this.cam.fit = this.fitScale();
    }
    // The regions settle and may be dragged: the default zoom is looked at again twice a second.
    if (this.frames % 30 === 1 || !this.home) this.home = this.homeScale();
    this.zoomOf();
    const p = f.palette;
    if (p.bg !== this.palette.bg || p.ink !== this.palette.ink) {
      this.palette = { bg: p.bg, surface: p.surface, ink: p.ink, contour: p.contour, pencil: p.pencil, accent: p.accent, dark: p.name === 'dark' };
      this.sprites.clear();
      this.uniformsDirty = true;
    }
    if (!this.started) {
      this.started = true;
      this.scene.init?.(this.api);
    }
    const easing = this.eased.step(this.dt, this.motion);
    this.stepAgents();
    if (live) this.scene.frame?.(this.api, this.dt);
    const main = this.newestMain();
    this.fly = main && main.pos ? { t: main.t, x: main.pos.x, y: main.pos.y } : main ? { t: main.t, x: -1e6, y: -1e6 } : null;
    // The ground changes by itself: while the level eases, an answer to a tap runs, an agent that moves it lives,
    // a uniform was set, or (for a ground that moves on its own) at its own rate.
    const stillHz = perLevel(this.scene.stillHz, this.level);
    let ticking = false;
    if (live && stillHz === undefined) ticking = true;
    else if (live && stillHz) {
      this.stillClock += this.dt * stillHz;
      const tick = Math.floor(this.stillClock);
      ticking = tick !== this.stillTick;
      this.stillTick = tick;
    }
    const groundAgent = this.agents.some((a) => this.kinds.find((k) => k.kind === a.kind)?.ground);
    // While the layers are warmed, a ground that a fly-by redraws every frame is redrawn too, so its canvas's buffers
    // are made then as well.
    const warmGround = this.warming > 0 && this.kinds.some((k) => k.ground);
    this.ground.wanted =
      (live && (easing || this.time < this.busyUntil || groundAgent || ticking || (this.pointerMoved && Boolean(this.scene.pointerUniform)))) || this.uniformsDirty || warmGround;
    this.uniformsDirty = false;
    this.pointerMoved = false;
    this.drawLayers(f);
  }

  private setModel(model: GraphModel): void {
    this.model = model;
    const topic = (n: GraphModel['nodes'][number]): SceneTopic => ({
      id: n.id,
      get x() {
        return n.x ?? 0;
      },
      get y() {
        return n.y ?? 0;
      },
      get level() {
        return n.level;
      },
      get r() {
        return n.recall;
      },
      get fog() {
        return n.fogged;
      },
      get c() {
        return n.clusterId;
      },
      get edge() {
        return n.edge;
      },
    });
    this.map = { topics: model.nodes.map(topic), regions: model.regions };
  }

  /** The scale that fits the whole map in the window (with 40 px margins), as the map's own fit. */
  private fitScale(): number {
    const nodes = this.model?.nodes ?? [];
    if (!nodes.length || !this.cam.width) return this.cam.scale;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, n.x ?? 0); y0 = Math.min(y0, n.y ?? 0); x1 = Math.max(x1, n.x ?? 0); y1 = Math.max(y1, n.y ?? 0);
    }
    return Math.min((this.cam.width - 80) / Math.max(1, x1 - x0), (this.cam.height - 80) / Math.max(1, y1 - y0));
  }

  /** The scale the map opens at, as `GraphCanvas`'s `fit`: every region with its radius, room for the bar and names. */
  private homeScale(): number {
    const regions = this.model?.regions ?? [];
    if (!regions.length || !this.cam.width) return 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of regions) {
      x0 = Math.min(x0, r.x - r.r); y0 = Math.min(y0, r.y - r.r); x1 = Math.max(x1, r.x + r.r); y1 = Math.max(y1, r.y + r.r);
    }
    return Math.min((this.cam.width - 80) / Math.max(1, x1 - x0), (this.cam.height - 158) / Math.max(1, y1 - y0));
  }

  /**
   * The scene's camera for this frame: its pixels `zoom` CSS px each (the zoom from the default one, clamped), at the
   * default zoom's scale when unclamped; its window the default view's around the map's centre, or the real window
   * when that is wider (`SPAN_MAX`). The pixel ratio follows the zoom in steps of √2, so sprites made per pixel ratio
   * stay sharp without being made again every frame of a zoom.
   */
  private zoomOf(): void {
    const c = this.cam, z = this.home > 0 ? c.scale / this.home : 1, k = clamp(z, ZOOM_MIN, ZOOM_MAX);
    const span = Math.min(Math.max(z, 1) / k, SPAN_MAX), v = this.vcam, sc = c.scale / k;
    const cx = c.origin.x + c.width / 2 / c.scale, cy = c.origin.y + c.height / 2 / c.scale;
    v.scale = sc;
    v.width = c.width * span;
    v.height = c.height * span;
    v.origin = { x: cx - v.width / 2 / sc, y: cy - v.height / 2 / sc };
    v.dpr = c.dpr * Math.pow(2, Math.round(Math.log2(k) * 2) / 2);
    v.fit = c.fit;
    v.screen = { width: c.width, height: c.height };
    v.zoom = this.zoom = k;
    this.off = { x: (v.origin.x - c.origin.x) * c.scale, y: (v.origin.y - c.origin.y) * c.scale };
  }

  /** CSS px per map unit for agents and effects (`uFxScale`): the scene camera's scale. */
  get fxScale(): number {
    return this.vcam.scale;
  }

  /** Draws on `ctx` from here in the scene's pixels (the canvas's own transform was CSS px). */
  private toScene(ctx: CanvasRenderingContext2D): void {
    const d = this.cam.dpr, k = this.zoom;
    ctx.setTransform(d * k, 0, 0, d * k, d * this.off.x, d * this.off.y);
  }

  /** A box on screen (CSS px) in the scene's pixels. */
  private sceneBox(b: readonly [number, number, number, number]): [number, number, number, number] {
    const k = this.zoom, o = this.off;
    return [(b[0] - o.x) / k, (b[1] - o.y) / k, (b[2] - o.x) / k, (b[3] - o.y) / k];
  }

  // ---------------------------------------------------------------- agents

  private newestMain(): Agent | null {
    for (let i = this.agents.length - 1; i >= 0; i--) if (this.agents[i]!.main) return this.agents[i]!;
    return null;
  }

  private spawn(k: KindState): Agent {
    const seed = Math.floor(Math.random() * 100000);
    const a: Agent = {
      kind: k.kind, main: k.main, id: ++this.seq, seed, start: this.time, age: 0, t: 0, alpha: 0, leaving: false,
      duration: k.duration[0] + (k.duration[1] - k.duration[0]) * Math.random(), linger: k.linger ?? 0, pos: null,
      path: { length: 0, at: () => ({ x: 0, y: 0, angle: 0, turn: 0 }) },
      fade: 0,
    };
    a.path = k.path ? k.path.call(this.scene, this.api, seed, a) : this.path(seed);
    this.agents.push(a);
    if (k.main) this.flyby.started(this.time, a.duration + a.linger);
    else if (k.high) k.next = this.time + k.high.every * (0.7 + Math.random() * 0.6);
    return a;
  }

  /** Spawns on the schedule, ages and fades the agents (1 s in at birth, 1 s out when the level no longer allows them). */
  private stepAgents(): void {
    if (this.dt > 0) {
      const main = this.kinds.find((k) => k.main);
      if (main && !this.held && this.flyby.due(this.time, this.agents.some((a) => a.main))) this.spawn(main);
      const visiting = this.visits.open(this.time, this.motion);
      for (const k of this.kinds) {
        if (k.main || !visiting || !k.high || this.time < k.next) continue;
        if (this.agents.filter((a) => a.kind === k.kind && !a.leaving).length < k.high.max) this.spawn(k);
        else k.next = this.time + 0.5;
      }
    }
    for (const a of this.agents) {
      a.age = this.time - a.start;
      a.t = Math.min(1, a.age / a.duration);
      const fade = a.fade as number;
      a.fade = a.leaving ? Math.max(0, fade - this.dt / AGENT_FADE) : Math.min(1, fade + this.dt / AGENT_FADE);
      const x = a.fade as number;
      a.alpha = x * x * (3 - 2 * x);
      a.pos = a.t < 1 ? a.path.at(a.t) : a.pos;
    }
    this.agents = this.agents.filter((a) => a.age <= a.duration + a.linger && !(a.leaving && (a.fade as number) <= 0));
  }

  /**
   * Tests: runs the scene's clock `seconds` forward at once, in steps of `h`, as live frames would (the level's
   * easing, the schedule, the agents, the scene's own life), without drawing; the next frame draws the result.
   */
  private advance(seconds: number, h = 1 / 30): void {
    let left = seconds;
    while (left > 1e-9) {
      const d = Math.min(h, left);
      left -= d;
      this.dt = d;
      this.time += d;
      this.eased.step(d, this.motion);
      this.stepAgents();
      this.scene.frame?.(this.api, d);
    }
    this.dt = 0;
    this.uniformsDirty = true;
  }

  /** Calm or Lively: nothing changes in a step; small agents fade out at Calm and the fly-by schedule is planned again. */
  setMotion(motion: Motion): void {
    if (motion === this.motion) return;
    this.motion = motion;
    if (motion === 'low') for (const a of this.agents) if (!a.main) a.leaving = true;
    this.flyby.setMotion(this.time, motion);
    this.scene.motion?.(this.api, motion);
  }

  /** A main fly-by now (the test hook and `api.flyNow`); `t` starts it part-way along its path. */
  flyNow(t = 0): Agent | null {
    const k = this.kinds.find((q) => q.main);
    if (!k || this.failed) return null;
    this.agents = this.agents.filter((a) => !a.main);
    const a = this.spawn(k);
    a.start = this.time - t * a.duration;
    a.fade = t > 0 ? 1 : 0;
    a.age = this.time - a.start;
    a.t = Math.min(1, a.age / a.duration);
    a.alpha = t > 0 ? 1 : 0;
    a.pos = a.path.at(a.t);
    return a;
  }

  /** A click on empty map (map units): the scene's small answer. */
  tap(x: number, y: number): void {
    if (this.failed || !this.scene.tap) return;
    this.taps++;
    this.scene.tap(this.api, x, y);
  }

  setPointer(x: number, y: number): void {
    this.pointer.x = x;
    this.pointer.y = y;
    this.pointerMoved = true;
  }

  // ---------------------------------------------------------------- the layers

  /** The frame in the scene's pixels (`vcam`); `zoom` CSS px each. */
  private view(): SceneView {
    const c = this.vcam;
    return {
      origin: c.origin, scale: c.scale, width: c.width, height: c.height, dpr: c.dpr, zoom: this.zoom, time: this.time, level: this.level, palette: this.palette,
      toScreen: (x, y) => [(x - c.origin.x) * c.scale, (y - c.origin.y) * c.scale],
      toMap: (sx, sy) => [c.origin.x + sx / c.scale, c.origin.y + sy / c.scale],
    };
  }

  private fitCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const w = Math.max(1, Math.round(this.cam.width * this.cam.dpr)), h = Math.max(1, Math.round(this.cam.height * this.cam.dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(this.cam.dpr, 0, 0, this.cam.dpr, 0, 0);
    return ctx;
  }

  /**
   * Every agent each frame while any is alive, from this frame's clock: traces under the points, bodies on top. The
   * two layers are hidden while nothing lives (an unused layer over the whole screen still costs the compositor) and
   * shown `LAYERS_EARLY` seconds before a fly-by or a visit is due. Their buffers are made beforehand: a few frames
   * after start, and again once a resize has settled, the layers are warmed (`warmAgents`), so a fly-by's first
   * frames never wait for the GPU to make them.
   */
  private drawLayers(f: SceneFrame): void {
    if (this.scene.drawBackdrop) this.drawBack(f);
    const key = `${Math.round(this.cam.width * this.cam.dpr)}x${Math.round(this.cam.height * this.cam.dpr)}`;
    if (key !== this.layerKey) {
      this.layerKey = key;
      this.layerFrames = this.drawnRun = this.warming = 0;
    }
    this.layerFrames++;
    // Drawn on by agents `WARM_FRAMES` frames in a row at this size, or through a whole warm-up: warmed. Not yet, and
    // nothing lives: a warm-up once the size has held (4 frames after start, `WARM_SETTLE` after a resize).
    this.drawnRun = this.agents.length || this.warming ? this.drawnRun + 1 : 0;
    const settled = this.layerFrames >= (this.frames > WARM_SETTLE ? WARM_SETTLE : 4);
    if (this.agents.length && this.drawnRun >= WARM_FRAMES) this.warmedKey = key;
    else if (!this.agents.length && !this.warming && this.warmedKey !== key && settled && this.scene.drawAgent && this.kinds.length) this.warming = WARM_FRAMES * 2;
    const [visit] = this.visits.window;
    const soon = this.time < this.warmUntil || (!this.held && this.time > this.flyby.next - LAYERS_EARLY) || (this.motion === 'high' && this.kinds.some((k) => !k.main) && this.time > visit - LAYERS_EARLY);
    // Shown ahead of an agent: warmed again, since Chrome may have given back a buffer or two while they were hidden.
    if (soon && !this.early && !this.agents.length && !this.warming && settled && this.scene.drawAgent && this.kinds.length) this.warming = WARM_FRAMES * 2;
    this.early = soon;
    const show = this.agents.length > 0 || soon || this.warming > 0;
    if (this.layers.top.hidden === show) this.layers.under.hidden = this.layers.top.hidden = !show;
    if (this.warming && !this.agents.length) {
      this.warmAgents(--this.warming);
      if (!this.warming) this.warmedKey = key;
      return;
    }
    this.warming = 0;
    if (!this.agents.length && !this.layersDrawn) return;
    const under = this.fitCanvas(this.layers.under), top = this.fitCanvas(this.layers.top);
    under.clearRect(0, 0, this.cam.width, this.cam.height);
    top.clearRect(0, 0, this.cam.width, this.cam.height);
    this.layersDrawn = this.agents.length > 0;
    if (!this.scene.drawAgent) return;
    this.toScene(under);
    this.toScene(top);
    const base = this.view();
    const names = f.labels().map((l) => this.sceneBox(l.box));
    for (const a of this.agents) {
      const view: AgentView = { ...base, agent: a, fly: a, under, names };
      under.save();
      top.save();
      this.scene.drawAgent.call(this.scene, top, a, view);
      under.restore();
      top.restore();
    }
  }

  /** Shows the agents' layers now, as the schedule does before a fly-by (the test hook, before a called one). */
  warmLayers(): void {
    this.warmUntil = this.time + LAYERS_EARLY * 2;
    this.layers.under.hidden = this.layers.top.hidden = false;
  }

  private drawBack(f: SceneFrame): void {
    const labels = f.labels();
    const c = this.cam;
    // Every name's place counts: a wash under a name moves with it (names follow their subjects each frame).
    let names = 0;
    for (const l of labels) names = (names * 31 + Math.round(l.box[0]) * 7 + Math.round(l.box[1])) | 0;
    const key = `${c.origin.x}|${c.origin.y}|${c.scale}|${c.width}|${c.height}|${this.field?.version ?? 0}|${labels.length}|${names}|${this.palette.bg}`;
    if (key === this.backKey) return;
    this.backKey = key;
    const ctx = this.fitCanvas(this.layers.back);
    ctx.clearRect(0, 0, c.width, c.height);
    this.layers.back.hidden = false;
    this.toScene(ctx);
    const view: BackdropView = {
      ...this.view(),
      labels: labels.map((l) => {
        const b = this.sceneBox(l.box);
        return { kind: l.kind, text: l.text, x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2, w: b[2] - b[0], h: b[3] - b[1] };
      }),
    };
    ctx.save();
    this.scene.drawBackdrop!.call(this.scene, ctx, view);
    ctx.restore();
  }

  /**
   * One frame of a warm-up (`left` frames still to come after it), on the shown layers: a mark of the faintest
   * strength in a corner each frame, so each frame is a change the compositor takes and the layer's buffer pool
   * fills, first the under layer's (`WARM_FRAMES` frames), then the top's, so a frame makes at most about one new
   * buffer; on the first, every kind of agent drawn once nearly invisible, since the first time a 2D canvas draws a
   * kind of shape the browser builds its shaders (~90 ms for the first plane in the prototypes); on the last, cleared.
   */
  private warmAgents(left: number): void {
    const under = this.fitCanvas(this.layers.under), top = this.fitCanvas(this.layers.top);
    const first = left === WARM_FRAMES * 2 - 1;
    const ctx = left >= WARM_FRAMES ? under : top;
    if (first || !left || ctx === under) under.clearRect(0, 0, this.cam.width, this.cam.height);
    if (first || !left || ctx === top) top.clearRect(0, 0, this.cam.width, this.cam.height);
    this.layersDrawn = left > 0;
    if (!left) return;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.004)';
    ctx.fillRect(left % 2, 0, 1, 1);
    if (!first || !this.scene.drawAgent) return;
    this.toScene(under);
    this.toScene(top);
    for (const k of this.kinds) {
      const a: Agent = { kind: k.kind, main: k.main, id: 0, seed: 7, start: this.time, age: 3, t: 0.3, alpha: 0.004, leaving: false, duration: 10, linger: 0, pos: null, path: this.path(7), warmup: true };
      try {
        a.path = k.path ? k.path.call(this.scene, this.api, 7, a) : a.path;
        under.save();
        top.save();
        this.scene.drawAgent.call(this.scene, top, a, { ...this.view(), agent: a, fly: a, under, names: [] });
      } catch {
        // A warm-up only.
      } finally {
        under.restore();
        top.restore();
      }
    }
  }

  // ---------------------------------------------------------------- points

  /**
   * A topic's point in the scene's style on its thin halo, stamped from one sprite (each look drawn once): one
   * `drawImage` a point, the cheapest way to put hundreds of hand-drawn marks on the map every frame. The halo is
   * drawn into the sprite at full strength and the point over it at its share of the halo's strength (in eighths),
   * and the sprite is stamped at the halo's strength. A kind the scene leaves to the app (`drawPoint` returns false)
   * is drawn by paint.ts as paths, halo included: a plain disc as a path costs a fifth of a stamp.
   */
  private point(ctx: CanvasRenderingContext2D, id: string, kind: PointInfo['kind'], x: number, y: number, r: number, alpha: number, color: string, lineWidth: number, haloR: number, haloAlpha: number, scale: number, dpr: number): boolean {
    const k = KINDS.indexOf(kind);
    if (kind === 'speck' && this.scene.drawSpeck && !this.failed && haloAlpha > 0) {
      this.scene.drawSpeck(ctx, x, y, r, alpha, color, scale);
      return true;
    }
    if (this.failed || haloAlpha <= 0 || !this.scene.drawPoint || this.declined[k]) return false;
    const boost = this.scene.pointStrength?.[kind] ?? 1;
    if (boost !== 1) {
      alpha *= boost;
      haloAlpha = Math.min(1, haloAlpha * boost);
    }
    if (dpr !== this.spriteDpr) {
      this.sprites.clear();
      this.spriteDpr = dpr;
    }
    let variant = this.variants.get(id);
    if (variant === undefined) this.variants.set(id, (variant = idHash(id) % Math.max(1, this.scene.spriteVariants ?? 1)));
    const css = r * scale;
    const share = Math.max(1, Math.min(8, Math.round((alpha / haloAlpha) * 8)));
    const bucket = Math.ceil(Math.log2(Math.max(0.5, css)) * 4);
    const keyOf = (b: number, q = share) => ((b + 16) * 64 + variant) * 32 + q * 3 + k;
    let sprite = this.sprites.get(keyOf(bucket));
    if (sprite === undefined) {
      if (this.budget-- > 0) {
        sprite = this.drawSprite(k, Math.pow(2, bucket / 4), css, variant, share / 8, color, lineWidth * scale, (haloR - r) * scale, dpr);
        if (this.sprites.size > 4000) this.sprites.clear();
        this.sprites.set(keyOf(bucket), sprite);
      } else {
        // New sprites cost ~0.2 ms each, so at most 8 are made a frame (zooming or dimming makes many new looks at
        // once): until its own is made, the same mark at a neighbouring size or strength stands in, so nothing
        // changes style.
        search: for (const dq of NEAR) for (const db of NEAR) if (share + dq >= 1 && share + dq <= 8 && (sprite = this.sprites.get(keyOf(bucket + db, share + dq)))) break search;
        if (!sprite) return false;
      }
    }
    if (!sprite) return false;
    const w = (sprite.canvas.width / dpr) * (css / sprite.size) / scale;
    ctx.globalAlpha = haloAlpha;
    ctx.drawImage(sprite.canvas, x - w / 2, y - w / 2, w, w);
    return true;
  }

  private drawSprite(kind: number, size: number, css: number, variant: number, share: number, color: string, lineWidth: number, pad: number, dpr: number): Sprite | null {
    const grow = size / Math.max(0.01, css);
    const halo = size + pad * grow;
    const half = Math.ceil(halo + 2);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.ceil(half * 2 * dpr);
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    const c = canvas.width / dpr / 2;
    g.fillStyle = this.look.halo;
    g.beginPath();
    g.arc(c, c, halo, 0, TAU);
    g.fill();
    g.globalAlpha = share;
    const info: PointInfo = { kind: KINDS[kind]!, alpha: share, color, lineWidth: lineWidth * grow, variant, scale: this.cam.scale, palette: this.palette };
    if (this.scene.drawPoint!.call(this.scene, g, c, c, size, info) === false) {
      this.declined[kind] = true;
      return null;
    }
    return { canvas, size };
  }

  // ---------------------------------------------------------------- the ground's state

  takeStamps(): Stamp[] {
    return this.stamps.splice(0, 16);
  }

  // ---------------------------------------------------------------- the api a scene gets

  private makeApi(): SceneApi {
    const self = this;
    // In the scene's pixels (`vcam`).
    const toScreen = (x: number, y: number): [number, number] => [(x - self.vcam.origin.x) * self.vcam.scale, (y - self.vcam.origin.y) * self.vcam.scale];
    const toMap = (sx: number, sy: number): [number, number] => [self.vcam.origin.x + sx / self.vcam.scale, self.vcam.origin.y + sy / self.vcam.scale];
    return {
      get time() { return self.time; },
      get dt() { return self.dt; },
      get motion() { return self.motion; },
      get level() { return self.level; },
      get agents() { return self.agents; },
      get fly() { return self.newestMain(); },
      get cam() { return self.vcam; },
      get palette() { return self.palette; },
      get map() { return self.map; },
      field: {
        at: (x, y) => self.fieldAt(x, y),
        spline: (x, y) => self.fieldSpline(x, y),
        box: () => self.field?.box ?? { x: 0, y: 0, w: 0, h: 0 },
        get version() { return self.field?.version ?? 0; },
        grid: () => { const f = self.field; return f && !f.empty ? { gx: f.gx, gy: f.gy, cols: f.cols, rows: f.rows, cell: CELL, land: f.land } : null; },
      },
      toScreen,
      toMap,
      set(name, value) {
        self.uniforms.set(name, typeof value === 'number' ? [value] : value);
        self.uniformsDirty = true;
      },
      // At full strength at both levels: a main fly-by's marks are part of it (Calm differs only in how rarely things
      // come and in having nothing small).
      stamp(x, y, radius, r, g, opts) {
        self.stamps.push({ x, y, radius, r: r || 0, g: g || 0, add: Boolean(opts?.add), edge: opts?.edge ?? 1 });
        const heal = self.scene.decay ?? [2, 2];
        self.healUntil = self.time + Math.max(heal[0], heal[1]) * 1.3 + 0.5;
      },
      animate(seconds) {
        self.busyUntil = Math.max(self.busyUntil, self.time + seconds);
      },
      path: (seed) => self.path(seed),
      isoPath: (level, x, y, opts) => self.isoPath(level, x, y, opts),
      softShadow,
      washLabels,
      redrawBack() {
        self.backKey = '';
      },
      flyNow: () => self.flyNow(),
    };
  }

  /**
   * A smooth S-curve across the scene's window (`vcam`), in map units, walked at an even speed: position, heading and turn come
   * from the curve itself (a table maps distance to the curve's parameter), so they change smoothly every frame.
   */
  path(seed: number): ScenePath {
    let s = (seed * 9301 + 49297) % 233280;
    const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
    const W = this.vcam.width, H = this.vcam.height, m = 70, ltr = rnd() < 0.5, sign = rnd() < 0.5 ? 1 : -1;
    const y0 = H * (0.25 + rnd() * 0.5), y1 = H * (0.25 + rnd() * 0.5), bow = H * (0.22 + rnd() * 0.12) * sign;
    let P: Array<[number, number]> = [[-m, y0], [W * 0.35, y0 + bow], [W * 0.65, y1 - bow], [W + m, y1]];
    if (!ltr) P = P.reverse();
    const o = { ...this.vcam.origin }, k = this.vcam.scale;
    P = P.map(([x, y]) => [o.x + x / k, o.y + y / k]);
    const bez = (u: number, i: 0 | 1) => { const v = 1 - u; return v * v * v * P[0]![i] + 3 * v * v * u * P[1]![i] + 3 * v * u * u * P[2]![i] + u * u * u * P[3]![i]; };
    const d1 = (u: number, i: 0 | 1) => { const v = 1 - u; return 3 * v * v * (P[1]![i] - P[0]![i]) + 6 * v * u * (P[2]![i] - P[1]![i]) + 3 * u * u * (P[3]![i] - P[2]![i]); };
    const d2 = (u: number, i: 0 | 1) => 6 * (1 - u) * (P[2]![i] - 2 * P[1]![i] + P[0]![i]) + 6 * u * (P[3]![i] - 2 * P[2]![i] + P[1]![i]);
    const N = 256, len = [0];
    for (let i = 1; i <= N; i++) len.push(len[i - 1]! + Math.hypot(bez(i / N, 0) - bez((i - 1) / N, 0), bez(i / N, 1) - bez((i - 1) / N, 1)));
    const total = len[N]!;
    const param = (u: number) => {
      const d = clamp(u, 0, 1) * total;
      let lo = 1, hi = N;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (len[mid]! < d) lo = mid + 1; else hi = mid; }
      return (lo - 1 + (d - len[lo - 1]!) / (len[lo]! - len[lo - 1]! || 1)) / N;
    };
    return {
      length: total,
      at(u) {
        const p = param(u), dx = d1(p, 0), dy = d1(p, 1), sp = Math.hypot(dx, dy) || 1e-9;
        const turn = ((dx * d2(p, 1) - dy * d2(p, 0)) / (sp * sp)) * (total / sp);
        return { x: bez(p, 0), y: bez(p, 1), angle: Math.atan2(dy, dx), turn };
      },
    };
  }

  private fieldAt(x: number, y: number): [number, number] {
    const f = this.field;
    if (!f || f.empty) return [0, 0];
    const fx = clamp((x - f.gx) / CELL, 0, f.cols - 1.001), fy = clamp((y - f.gy) / CELL, 0, f.rows - 1.001);
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, c = f.cols;
    const get = (a: Float32Array) => (a[j * c + i]! * (1 - u) + a[j * c + i + 1]! * u) * (1 - v) + (a[(j + 1) * c + i]! * (1 - u) + a[(j + 1) * c + i + 1]! * u) * v;
    return [get(f.land), get(f.dens)];
  }

  /** The fields exactly as the shader's `field()` sees them (the cubic B-spline). */
  private fieldSpline(x: number, y: number): [number, number] {
    const f = this.field;
    if (!f || f.empty) return [0, 0];
    const fx = (x - f.gx) / CELL, fy = (y - f.gy) / CELL, i = Math.floor(fx), j = Math.floor(fy), c = f.cols;
    const w = (t: number) => { const s = 1 - t, t2 = t * t, t3 = t2 * t; return [(s * s * s) / 6, (3 * t3 - 6 * t2 + 4) / 6, (-3 * t3 + 3 * t2 + 3 * t + 1) / 6, t3 / 6]; };
    const wx = w(fx - i), wy = w(fy - j);
    let l = 0, d = 0;
    for (let b = 0; b < 4; b++) {
      const row = clamp(j + b - 1, 0, f.rows - 1) * c;
      for (let a = 0; a < 4; a++) {
        const k = wx[a]! * wy[b]!, ii = row + clamp(i + a - 1, 0, c - 1);
        l += k * f.land[ii]!;
        d += k * f.dens[ii]!;
      }
    }
    return [l, d];
  }

  /**
   * A path along the known-land iso line `level` from the point of it nearest (x, y), about `length` map units
   * long (shorter if the line closes or fades), with the higher land on the left (`dir` -1: on the right).
   */
  isoPath(level: number, x: number, y: number, opts: { length?: number; step?: number; dir?: 1 | -1 } = {}): ScenePath | null {
    const h = opts.step ?? 3, want = opts.length ?? 300, dir = opts.dir === -1 ? -1 : 1;
    const sp = (px: number, py: number) => this.fieldSpline(px, py)[0];
    const grad = (px: number, py: number): [number, number] => { const e = 1.5; return [(sp(px + e, py) - sp(px - e, py)) / (2 * e), (sp(px, py + e) - sp(px, py - e)) / (2 * e)]; };
    const project = (p: [number, number]): [number, number] | null => {
      for (let k = 0; k < 8; k++) {
        const v = sp(p[0], p[1]) - level, g = grad(p[0], p[1]), g2 = g[0] * g[0] + g[1] * g[1];
        if (g2 < 1e-12) return null;
        const s = clamp(v / Math.sqrt(g2), -40, 40) / Math.sqrt(g2);
        p = [p[0] - g[0] * s, p[1] - g[1] * s];
        if (Math.abs(v) < 1e-4) break;
      }
      return Math.abs(sp(p[0], p[1]) - level) < 0.02 * Math.max(level, 0.05) ? p : null;
    };
    let p = project([x, y]);
    if (!p) return null;
    const pts: Array<[number, number]> = [p];
    let closed = false;
    for (let n = 0; n * h < want; n++) {
      const g = grad(p[0], p[1]), gl = Math.hypot(g[0], g[1]);
      if (gl < 1e-7) break;
      const q = project([p[0] + (g[1] / gl) * h * dir, p[1] - (g[0] / gl) * h * dir]);
      if (!q) break;
      p = q;
      pts.push(p);
      if (n > 8 && Math.hypot(p[0] - pts[0]![0], p[1] - pts[0]![1]) < h * 0.9) { closed = true; break; }
    }
    if (pts.length < 3) return null;
    const N = pts.length, len = [0], ang: number[] = [];
    for (let i = 1; i < N; i++) len.push(len[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    for (let i = 0; i < N; i++) { const a = pts[Math.max(0, i - 1)]!, b = pts[Math.min(N - 1, i + 1)]!; ang.push(Math.atan2(b[1] - a[1], b[0] - a[0])); }
    for (let i = 1; i < N; i++) { while (ang[i]! - ang[i - 1]! > Math.PI) ang[i]! -= TAU; while (ang[i]! - ang[i - 1]! < -Math.PI) ang[i]! += TAU; }
    const total = len[N - 1] || 1e-9;
    return {
      length: total,
      closed,
      at(u) {
        const d = clamp(u, 0, 1) * total;
        let lo = 1, hi = N - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (len[mid]! < d) lo = mid + 1; else hi = mid; }
        const f = (d - len[lo - 1]!) / (len[lo]! - len[lo - 1]! || 1), A = pts[lo - 1]!, B = pts[lo]!;
        return { x: A[0] + (B[0] - A[0]) * f, y: A[1] + (B[1] - A[1]) * f, angle: ang[lo - 1]! + (ang[lo]! - ang[lo - 1]!) * f, turn: ((ang[lo]! - ang[lo - 1]!) / (len[lo]! - len[lo - 1]! || 1)) * total };
      },
    };
  }

  // ---------------------------------------------------------------- leaving

  /** The GPU is missing or failed: the scene steps aside for the map's life and the still twin shows. */
  fail(): void {
    if (this.failed) return;
    this.failed = true;
    for (const c of [this.layers.under, this.layers.top, this.layers.back]) {
      c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
      c.hidden = true;
    }
  }

  dispose(): void {
    this.fail();
    if (this.testing) delete (window as { __brainScene?: unknown }).__brainScene;
  }

  // ---------------------------------------------------------------- tests and screenshots

  /**
   * `window.__brainScene`, only in development and on a demo server with test routes (never for learners):
   * call a fly-by, set the clock, hold it still, read the state.
   */
  private installHook(): void {
    const self = this;
    (window as { __brainScene?: unknown }).__brainScene = {
      id: this.id,
      /** A main fly-by now, `t` (0..1) of the way along; returns its id. */
      fly: (t = 0) => self.flyNow(t)?.id ?? null,
      /** Shows the agents' layers now, as the schedule does 1.5 s before a fly-by (call it a moment before `fly`). */
      warm: () => self.warmLayers(),
      /** Ends every agent at once. */
      clear: () => { self.agents = []; },
      /** Moves the scene clock to `t` seconds (agents follow it; the schedule is checked on the next live frame). */
      setClock: (t: number) => { self.time = t; },
      /** Runs the clock `s` scene seconds forward now, in steps of `h` (default 1/30 s), without waiting for frames. */
      advance: (s: number, h?: number) => self.advance(s, h),
      /** Each live frame advances exactly `dt` scene seconds (null: the wall clock again), so frames count, not time. */
      fixedStep: (dt: number | null) => { self.testDt = dt; },
      /** How freshly the ground is marked at a map point (r, g in 0..1), as the shader reads it; null before the first draw. */
      disturbAt: (x: number, y: number) => self.ground.disturbAt(x, y),
      /** Calm or Lively now (as the setting does on the next frame). */
      motion: (m: Motion) => self.setMotion(m),
      /** Holds the clock still (true) or lets it run (false), for screenshots. */
      freeze: (on: boolean) => { self.frozen = on; },
      /** Holds the schedule's main fly-bys back (true) or lets them come (false); a called one still comes, visits go on. */
      hold: (on: boolean) => { self.held = on; },
      tap: (x: number, y: number) => self.tap(x, y),
      /** Where a map point is on screen (CSS px from the map's top-left), as the map draws it. */
      toCss: (x: number, y: number) => [(x - self.cam.origin.x) * self.cam.scale, (y - self.cam.origin.y) * self.cam.scale],
      state: () => ({
        id: self.id,
        live: self.live,
        failed: self.failed,
        time: self.time,
        level: self.level,
        motion: self.motion,
        nextFlyby: self.flyby.next,
        /** Scene seconds until which an answer to a tap keeps the ground redrawing. */
        answerUntil: self.busyUntil,
        visit: self.visits.window,
        taps: self.taps,
        agents: self.agents.map((a) => ({ id: a.id, kind: a.kind, main: a.main, t: a.t, alpha: a.alpha, pos: a.pos ? { x: a.pos.x, y: a.pos.y } : null })),
        layers: { under: !self.layers.under.hidden, top: !self.layers.top.hidden },
        /** CSS px per scene pixel (the zoom from the default one, clamped), and the scene's camera. */
        zoom: self.zoom,
        cam: { origin: { ...self.vcam.origin }, scale: self.vcam.scale, width: self.vcam.width, height: self.vcam.height },
        /** The layers' buffers are made at their present size (a warm-up or agents drew on them `WARM_FRAMES` frames in a row). */
        warmed: self.warmedKey !== '' && self.warmedKey === self.layerKey,
      }),
    };
  }
}
