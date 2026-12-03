import { z } from 'zod';

/**
 * Tier-1 visual specs (SPEC §9.2, ADR 0012). A model writes one of these as
 * JSON; the app checks it here and draws it in Brain's theme. Specs scale from
 * a three-box sketch to a deep model through optional fields, and every kind
 * may carry 1-3 "try this" prompts that make the learner act and predict.
 */

const Id = z.string().min(1).max(40);
const Caption = z.string().max(240).optional();
const Title = z.string().max(80).optional();
/** Up to three short prompts that ask the learner to act and predict ("Raise r to 10%: what happens to the doubling time?"). */
const Try = z.array(z.string().max(160)).max(3).optional();
/** A number, or a formula over the spec's sliders (and x, t where the field says so). */
const Value = z.union([z.number(), z.string().max(200)]);
const Vec3 = z.tuple([Value, Value, Value]);

/** A22: the look. `precise` (default) draws exact; `sketch` draws by hand, for a first rough picture of an idea. */
export const LOOKS = ['precise', 'sketch'] as const;
const Look = z.enum(LOOKS).optional().catch(undefined);

const common = { title: Title, caption: Caption, try: Try, style: Look };

/** A slider. Its id is the name formulas use. */
export const ParamSchema = z.object({
  id: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'a slider id must be a plain name like r or rate').max(24),
  label: z.string().max(40).optional(),
  min: z.number(),
  max: z.number(),
  step: z.number().positive().optional(),
  value: z.number().optional(),
  unit: z.string().max(12).optional(),
});
export type Param = z.infer<typeof ParamSchema>;
const Params = z.array(ParamSchema).max(8).optional();

// ---------- graph (4B) ----------

const GraphFrame = z.object({
  caption: Caption,
  /** Nodes drawn as current / visited. */
  active: z.array(Id).max(60).optional(),
  visited: z.array(Id).max(60).optional(),
  /** Edges drawn heavier, as [from, to]. */
  edges: z.array(z.tuple([Id, Id])).max(120).optional(),
  /** A short note beside a node, e.g. a distance. */
  labels: z.record(Id, z.string().max(16)).optional(),
});

export const GraphVisualSchema = z.object({
  kind: z.literal('graph'),
  ...common,
  directed: z.boolean().default(false),
  nodes: z
    .array(z.object({ id: Id, label: z.string().max(24).optional(), x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() }))
    .min(1)
    .max(40),
  edges: z.array(z.object({ from: Id, to: Id, label: z.string().max(12).optional() })).max(120).default([]),
  /** The state shown before any step. */
  start: GraphFrame.optional(),
  steps: z.array(GraphFrame).max(40).optional(),
});

// ---------- array (4B) ----------

const Item = z.union([z.string().max(12), z.number()]);
const ArrayFrame = z.object({
  caption: Caption,
  items: z.array(Item).max(32).optional(),
  highlight: z.array(z.number().int().min(0)).max(32).optional(),
  /** Indices already in their final place (sorted, done). */
  done: z.array(z.number().int().min(0)).max(32).optional(),
  pointers: z.array(z.object({ label: z.string().max(8), index: z.number().int().min(0) })).max(4).optional(),
});

export const ArrayVisualSchema = z.object({
  kind: z.literal('array'),
  ...common,
  items: z.array(Item).min(1).max(32),
  start: ArrayFrame.optional(),
  steps: z.array(ArrayFrame).max(60).optional(),
});

// ---------- plot-lab (the 4B `plot`, grown) ----------

export const PlotLabSchema = z.object({
  kind: z.literal('plot-lab'),
  ...common,
  x: z.object({ label: z.string().max(30).optional(), min: z.number(), max: z.number() }),
  y: z.object({ label: z.string().max(30).optional(), min: z.number().optional(), max: z.number().optional() }).optional(),
  params: Params,
  series: z
    .array(
      z.object({
        label: z.string().max(40).optional(),
        /** y = fn(x, sliders). */
        fn: z.string().max(200).optional(),
        points: z.array(z.tuple([z.number(), z.number()])).max(500).optional(),
        /** A curve (x(t), y(t)) for t in [t0, t1]. */
        parametric: z.object({ x: z.string().max(200), y: z.string().max(200), t: z.tuple([z.number(), z.number()]) }).optional(),
      }),
    )
    .max(5)
    .default([]),
  /** Arrows (dx, dy) over the plane: vector fields and phase portraits. */
  field: z.object({ dx: z.string().max(200), dy: z.string().max(200), label: z.string().max(40).optional() }).optional(),
  /** Shading of z = fn(x, y): surfaces seen from above, densities, loss landscapes. */
  heat: z.object({ fn: z.string().max(200), label: z.string().max(40).optional() }).optional(),
  marks: z.array(z.object({ x: Value, y: Value, label: z.string().max(24).optional() })).max(12).optional(),
});

// ---------- explorable ----------

export const ExplorableSchema = z.object({
  kind: z.literal('explorable'),
  ...common,
  // S-292: none of its own is fine inside an explorer or a composite, whose shared sliders feed it.
  params: z.array(ParamSchema).max(8).default([]),
  toggles: z.array(z.object({ id: ParamSchema.shape.id, label: z.string().max(40), value: z.boolean().default(false) })).max(4).optional(),
  /** Named intermediate values, in order; later formulas may use earlier ones. */
  derived: z.array(z.object({ id: ParamSchema.shape.id, expr: z.string().max(200) })).max(12).optional(),
  readouts: z
    .array(z.object({ label: z.string().max(40), expr: z.string().max(200), unit: z.string().max(12).optional(), digits: z.number().int().min(0).max(6).optional() }))
    .max(8)
    .default([]),
  chart: z
    .object({
      x: z.object({ label: z.string().max(30).optional(), min: Value, max: Value }),
      y: z.object({ label: z.string().max(30).optional(), min: z.number().optional(), max: z.number().optional() }).optional(),
      series: z.array(z.object({ label: z.string().max(40).optional(), fn: z.string().max(200) })).min(1).max(4),
      marks: z.array(z.object({ x: Value, y: Value, label: z.string().max(24).optional() })).max(6).optional(),
    })
    .optional(),
});

// ---------- stepper ----------

const Scalar = z.union([z.string().max(40), z.number(), z.boolean(), z.null()]);
const Cell = z.union([z.string().max(10), z.number(), z.null()]);

const StepperFrame = z.object({
  caption: Caption,
  /** 1-based line of `code` being run. */
  line: z.number().int().min(1).optional(),
  /** Variables that change; the rest keep their last value. */
  vars: z.record(z.string().max(24), Scalar).optional(),
  /** Array panel (as in kind array). */
  items: z.array(Item).max(32).optional(),
  highlight: z.array(z.number().int().min(0)).max(32).optional(),
  done: z.array(z.number().int().min(0)).max(32).optional(),
  pointers: z.array(z.object({ label: z.string().max(8), index: z.number().int().min(0) })).max(4).optional(),
  /** Table panel: cells written in this frame, as [row, col, value]; they stay written. */
  set: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0), Cell])).max(80).optional(),
  /** Table cells to look at in this frame, as [row, col]. */
  mark: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(12).optional(),
  /** A line of output, kept below the panels. */
  out: z.string().max(80).optional(),
});

export const StepperSchema = z.object({
  kind: z.literal('stepper'),
  ...common,
  code: z.object({ lang: z.string().max(16).optional(), lines: z.array(z.string().max(100)).min(1).max(40) }).optional(),
  items: z.array(Item).max(32).optional(),
  table: z
    .object({
      rows: z.array(z.string().max(12)).max(16).optional(),
      cols: z.array(z.string().max(12)).max(16).optional(),
      cells: z.array(z.array(Cell).max(16)).min(1).max(16),
    })
    .optional(),
  vars: z.record(z.string().max(24), Scalar).optional(),
  frames: z.array(StepperFrame).min(1).max(80),
});

// ---------- system-flow ----------

export const SystemFlowSchema = z.object({
  kind: z.literal('system-flow'),
  ...common,
  /** Rate unit for capacities and flows, e.g. GB/s, req/s, L/min. */
  unit: z.string().max(12).optional(),
  /** Unit of link latency, e.g. ns, ms. */
  latencyUnit: z.string().max(8).optional(),
  params: Params,
  groups: z.array(z.object({ id: Id, label: z.string().max(40) })).max(6).optional(),
  nodes: z
    .array(
      z.object({
        id: Id,
        label: z.string().max(28).optional(),
        /** A short second line, e.g. "80 GB". */
        note: z.string().max(28).optional(),
        group: Id.optional(),
        x: z.number().min(0).max(1).optional(),
        y: z.number().min(0).max(1).optional(),
      }),
    )
    .min(2)
    .max(24),
  links: z
    .array(z.object({ from: Id, to: Id, capacity: Value.optional(), latency: Value.optional(), label: z.string().max(20).optional() }))
    .min(1)
    .max(40),
  flows: z
    .array(z.object({ label: z.string().max(28).optional(), path: z.array(Id).min(2).max(12), rate: Value }))
    .min(1)
    .max(8),
});

// ---------- memory-layout ----------

const FieldSchema = z.object({
  name: z.string().min(1).max(24),
  /** Bytes of one element. */
  size: z.number().int().min(1).max(256),
  /** Alignment in bytes; defaults to min(size, 8). */
  align: z.number().int().min(1).max(64).optional(),
  /** Given offset; when every field has one, no padding is computed. */
  offset: z.number().int().min(0).optional(),
  /** Elements, for an array field such as x[8]. */
  count: z.number().int().min(1).max(256).optional(),
  type: z.string().max(16).optional(),
});

export const MemoryLayoutSchema = z.object({
  kind: z.literal('memory-layout'),
  ...common,
  /** Address of byte 0 (shown in hex). */
  base: z.number().int().min(0).optional(),
  /** Bytes per drawn row. */
  rowBytes: z.number().int().min(4).max(64).optional(),
  /** Cache line size; 0 hides line boundaries. */
  lineBytes: z.number().int().min(0).max(256).optional(),
  /** Layouts the learner can switch between (packed or reordered fields, AoS and SoA). */
  layouts: z
    .array(
      z.object({
        name: z.string().max(30),
        fields: z.array(FieldSchema).min(1).max(32),
        packed: z.boolean().optional(),
        /** An array of this many structs. */
        repeat: z.number().int().min(1).max(64).optional(),
      }),
    )
    .min(1)
    .max(4),
  /** An access sequence the learner steps through, with cache hits and misses. */
  accesses: z
    .array(
      z.object({
        field: z.string().max(24).optional(),
        /** Element of an array field, or which struct of a repeated layout. */
        index: z.number().int().min(0).optional(),
        offset: z.number().int().min(0).optional(),
        size: z.number().int().min(1).max(64).optional(),
        /** Core or thread making the access; different ones keep separate caches. */
        by: z.string().max(12).optional(),
        write: z.boolean().optional(),
        caption: Caption,
      }),
    )
    .max(64)
    .optional(),
  /** Cache size in lines per core (fully associative, LRU). */
  cacheLines: z.number().int().min(1).max(64).optional(),
  /** Spans worth naming: a page, head and tail of a ring buffer. */
  regions: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(1), label: z.string().max(24) })).max(8).optional(),
});

// ---------- scene-3d ----------

const Style = z.enum(['ink', 'accent', 'pencil']).optional();

export const SceneObjectSchema = z.object({
  id: Id.optional(),
  type: z.enum(['point', 'vector', 'segment', 'polyline', 'face', 'sphere', 'box', 'label']),
  /** Position (point, sphere, label, box centre) or start (vector, segment). */
  at: Vec3.optional(),
  /** End of a vector or segment. */
  to: Vec3.optional(),
  /** Corners of a polyline or face. */
  points: z.array(Vec3).max(64).optional(),
  radius: Value.optional(),
  size: Vec3.optional(),
  label: z.string().max(24).optional(),
  /** Moves with this object's frame: chains build arms and orbits. */
  parent: Id.optional(),
  /** Own frame: rotate about an axis (degrees), then translate. */
  rotate: z.object({ axis: Vec3, angle: Value }).optional(),
  translate: Vec3.optional(),
  style: Style,
});

export const Scene3dSchema = z.object({
  kind: z.literal('scene-3d'),
  ...common,
  params: Params,
  /** Starting view, degrees. */
  camera: z.object({ yaw: z.number().optional(), pitch: z.number().optional(), zoom: z.number().positive().optional() }).optional(),
  axes: z.boolean().default(true),
  grid: z.boolean().default(false),
  objects: z.array(SceneObjectSchema).min(1).max(120),
});

// ---------- state-machine (5D) ----------

const Unit01 = z.number().min(0).max(1).optional();

export const StateMachineSchema = z.object({
  kind: z.literal('state-machine'),
  ...common,
  states: z.array(z.object({ id: Id, label: z.string().max(24).optional(), accept: z.boolean().optional(), x: Unit01, y: Unit01 })).min(1).max(16),
  /** The start state (the first one when left out). */
  start: Id.optional(),
  /** `on` is a symbol ("1"), a list ("a,b") or an event with its action ("rcv SYN / send ACK"). */
  transitions: z.array(z.object({ from: Id, to: Id, on: z.string().min(1).max(40) })).max(48),
  /** Symbols or events fed in one per step; the machine follows the first matching transition. */
  input: z.array(z.string().min(1).max(40)).max(40).optional(),
});

// ---------- timeline (5D) ----------

export const TimelineSchema = z.object({
  kind: z.literal('timeline'),
  ...common,
  unit: z.string().max(12).optional(),
  lanes: z.array(z.object({ id: Id, label: z.string().max(24).optional() })).min(1).max(12),
  spans: z
    .array(
      z.object({
        lane: Id,
        start: z.number(),
        end: z.number(),
        label: z.string().max(16).optional(),
        /** accent = the thing to look at; stall = waiting or a bubble; muted = background work. */
        tone: z.enum(['normal', 'accent', 'stall', 'muted']).optional().catch(undefined),
      }),
    )
    .min(1)
    .max(120),
  marks: z.array(z.object({ at: z.number(), label: z.string().max(24) })).max(12).optional(),
  /** Step a cursor through the time units (one step per unit). */
  cursor: z.boolean().optional(),
});

// ---------- sim-sandbox (5D) ----------

export const SimSandboxSchema = z.object({
  kind: z.literal('sim-sandbox'),
  ...common,
  params: Params,
  /** How many bodies; each starts from the init formulas over i (0..n-1), n and the sliders. */
  count: z.number().int().min(1).max(80),
  init: z.object({ x: Value, y: Value, vx: Value.optional(), vy: Value.optional() }),
  /** Acceleration each tick, over x y vx vy i n t, the centre of mass cx cy, and the sliders. */
  rules: z.object({ ax: Value.optional(), ay: Value.optional() }),
  dt: z.number().positive().max(1).default(0.05),
  bounds: z.object({ w: z.number().positive().default(10), h: z.number().positive().default(10), edge: z.enum(['bounce', 'wrap', 'none']).default('bounce') }).default({ w: 10, h: 10, edge: 'bounce' }),
  trail: z.boolean().default(false),
});

// ---------- mini-lab (6B-4, S-156) ----------

/** A point of a lab, by its letter ("a"), or a place given by two formulas. */
const LabPlace = z.union([z.string().regex(/^[a-z]$/, 'a point is named by one lowercase letter'), z.tuple([Value, Value])]);
const LabStyle = { label: z.string().max(40).optional(), dashed: z.boolean().optional() };

/**
 * A mini-lab: a plane with points the learner drags, things built on them
 * (segments, arrows, lines, circles, polygons, curves) and quantities that
 * follow live. Bigger than the other kinds, and hands-on: there is nothing
 * to read until something is moved. Formulas see each point as two names,
 * its letter followed by x or y (point a is ax and ay), and the sliders.
 */
export const MiniLabSchema = z.object({
  kind: z.literal('mini-lab'),
  ...common,
  params: Params,
  /** The part of the plane in view. */
  view: z.object({ x: z.tuple([z.number(), z.number()]), y: z.tuple([z.number(), z.number()]) }).default({ x: [-6, 6], y: [-4, 4] }),
  grid: z.boolean().default(true),
  /** What the learner drags. `lock` keeps a point on a horizontal (y fixed) or vertical (x fixed) line; `snap` rounds to a step. */
  points: z
    .array(z.object({ id: z.string().regex(/^[a-z]$/, 'a point is named by one lowercase letter'), x: z.number(), y: z.number(), label: z.string().max(24).optional(), lock: z.enum(['x', 'y']).optional(), snap: z.number().positive().optional() }))
    .min(1)
    .max(6),
  /** Named intermediate values, in order; later formulas may use earlier ones. */
  derived: z.array(z.object({ id: ParamSchema.shape.id, expr: z.string().max(200) })).max(12).optional(),
  shapes: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('segment'), from: LabPlace, to: LabPlace, ...LabStyle }),
        z.object({ type: z.literal('vector'), from: LabPlace, to: LabPlace, ...LabStyle }),
        z.object({ type: z.literal('line'), through: z.tuple([LabPlace, LabPlace]), ...LabStyle }),
        z.object({ type: z.literal('circle'), center: LabPlace, r: Value, ...LabStyle }),
        z.object({ type: z.literal('polygon'), points: z.array(LabPlace).min(3).max(8), ...LabStyle }),
        /** y as a formula of x. */
        z.object({ type: z.literal('curve'), fn: z.string().max(200), ...LabStyle }),
        /** A place that follows from the others (a midpoint, a projection, a centroid). */
        z.object({ type: z.literal('point'), at: z.tuple([Value, Value]), ...LabStyle }),
      ]),
    )
    .max(16)
    .default([]),
  readouts: z
    .array(z.object({ label: z.string().max(40), expr: z.string().max(200), unit: z.string().max(12).optional(), digits: z.number().int().min(0).max(6).optional() }))
    .max(6)
    .default([]),
  /** A small task: reached when `expr` is above zero ("abs(ax*bx+ay*by) < 0.05" is written as "0.05-abs(ax*bx+ay*by)"). */
  goal: z.object({ label: z.string().max(120), expr: z.string().max(200) }).optional(),
});

// ---------- zoom-stack (5D) ----------

export const ZoomStackSchema = z.object({
  kind: z.literal('zoom-stack'),
  ...common,
  levels: z
    .array(
      z.object({
        label: z.string().min(1).max(40),
        caption: Caption,
        parts: z.array(z.object({ label: z.string().min(1).max(32), note: z.string().max(60).optional() })).min(1).max(8),
        /** The part the next level zooms into. */
        focus: z.number().int().min(0).optional(),
      }),
    )
    .min(2)
    .max(6),
});

// ---------- the union ----------

// ---------- Visuals III (8C, S-298) ----------

/**
 * A topic's big picture (owner, 2026-12-01: big picture first): the general
 * idea at the root, the general case beneath it, applications and examples
 * as leaves; labelled links read as sentences ("formalised by"). A tree by
 * construction (each node names its parent), up to three levels below the
 * root; `here` marks where the session is, `done` what is behind.
 */
export const ConceptMapSchema = z.object({
  kind: z.literal('concept-map'),
  ...common,
  root: z.object({ label: z.string().min(1).max(40), note: z.string().max(160).optional() }),
  nodes: z
    .array(
      z.object({
        id: Id,
        /** Another node's id, or "root". */
        parent: Id,
        label: z.string().min(1).max(40),
        /** The link from the parent, read as a sentence: "Bayes' rule" — formalised by → "prior". */
        rel: z.string().max(20).optional(),
        note: z.string().max(160).optional(),
        /** A concrete case rather than a concept. */
        example: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(18),
  /** Up to three cross-links between branches, shown when one of their ends is chosen. */
  links: z.array(z.object({ from: Id, to: Id, label: z.string().max(20).optional() })).max(3).optional(),
  here: Id.optional(),
  done: z.array(Id).max(18).optional(),
});

/** One side of a contrast. */
const ContrastSide = z.object({
  label: z.string().min(1).max(40),
  /** The side as a formula (LaTeX), when it has one. */
  tex: z.string().max(120).optional(),
  note: z.string().max(140).optional(),
  /** A small picture of this side: a full spec of another single kind. */
  picture: z.lazy(() => PanelSpecSchema).optional(),
});

/**
 * Two ideas learners mix up, side by side in the same words (Rittle-Johnson,
 * Star & Durkin: aligned comparison), the rows that differ marked as the key
 * ones, the trap said out loud, and a few "which one is this?" cases.
 */
export const ContrastSchema = z.object({
  kind: z.literal('contrast'),
  ...common,
  a: ContrastSide,
  b: ContrastSide,
  rows: z.array(z.object({ aspect: z.string().min(1).max(32), a: z.string().min(1).max(110), b: z.string().min(1).max(110), key: z.boolean().optional() })).min(2).max(7),
  /** The confusion itself, said as a sentence. */
  trap: z.string().max(220).optional(),
  takeaway: z.string().max(200).optional(),
  check: z.array(z.object({ case: z.string().min(1).max(180), answer: z.enum(['a', 'b', 'both']), why: z.string().max(200).optional() })).max(6).optional(),
});

/**
 * A derivation one line at a time: each line LaTeX, the parts that are the
 * same idea from line to line marked with \hl{a}{…} (keys a to d) so the
 * app colours them alike and moves them into place; each line has its reason,
 * and a line may first ask the learner to predict it.
 */
export const DerivationSchema = z.object({
  kind: z.literal('derivation'),
  ...common,
  steps: z
    .array(
      z.object({
        tex: z.string().min(1).max(220),
        why: z.string().max(120).optional(),
        ask: z.object({ q: z.string().min(1).max(160), choices: z.array(z.string().min(1).max(80)).min(2).max(4), answer: z.number().int().min(0).max(3) }).optional(),
      }),
    )
    .min(2)
    .max(12),
  /** What each highlight key means, in words: {"a": "the joint probability"}. */
  keys: z.object({ a: z.string().max(60).optional(), b: z.string().max(60).optional(), c: z.string().max(60).optional(), d: z.string().max(60).optional() }).optional(),
});

/** The operations a computation graph's node may be (the app computes values and gradients). */
export const GRAPH_OPS = ['input', 'const', 'add', 'sub', 'mul', 'div', 'neg', 'pow', 'exp', 'ln', 'tanh', 'relu', 'sigmoid', 'max', 'square', 'fn'] as const;

/**
 * 8C (S-298): a calculation as connected operations (Olah's computational
 * graphs, CS231n circuits, micrograd): values flow forward and gradients back,
 * one node a step, with the local rule written out. The model gives only the
 * structure; the app computes every value and gradient, so a spec cannot be
 * numerically wrong. Inputs are sliders (`param`) or numbers.
 */
export const ComputationGraphSchema = z.object({
  kind: z.literal('computation-graph'),
  ...common,
  params: Params,
  nodes: z
    .array(
      z.object({
        id: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'a node id must be a plain name like q or h1').max(16),
        op: z.enum(GRAPH_OPS),
        /** The nodes this one takes, in order (2 for add, sub, mul, div, max, pow; 1 for the others; up to 3 for fn). */
        of: z.array(z.string().max(16)).max(3).optional(),
        /** An input's slider. */
        param: z.string().max(24).optional(),
        /** An input's or a constant's value (a number or a formula over the sliders). */
        value: Value.optional(),
        label: z.string().max(24).optional(),
        /** fn: its output as a formula in a, b, c (its inputs in order). */
        expr: z.string().max(200).optional(),
        /** fn: the derivative with respect to each input, in a, b, c and out (the node's own value). */
        d: z.array(z.string().max(200)).max(3).optional(),
      }),
    )
    .min(2)
    .max(16),
  output: z.string().max(16),
  /** A sub-circuit drawn as one group (a sigmoid made of several gates). */
  groups: z.array(z.object({ of: z.array(z.string().max(16)).min(2).max(8), label: z.string().max(24) })).max(3).optional(),
  /** A line about a node, shown when its step comes. */
  notes: z.record(z.string(), z.string().max(160)).optional(),
});

/**
 * 8C (S-298): the plane under a 2×2 matrix or a map (3Blue1Brown's essence of
 * linear algebra, Setosa's eigenvectors): the grid bends from identity as t
 * goes from 0 to 1; the basis vectors, the unit square (its area is the
 * determinant), the eigen-directions and a few vectors move with it.
 */
export const TransformSchema = z
  .object({
    kind: z.literal('transform'),
    ...common,
    params: Params,
    /** Rows of the matrix; entries are numbers or formulas over the sliders. */
    matrix: z.tuple([z.tuple([Value, Value]), z.tuple([Value, Value])]).optional(),
    /** A non-linear map: the image of (x, y), formulas in x, y and the sliders. */
    map: z.object({ x: z.string().max(200), y: z.string().max(200) }).optional(),
    grid: z.enum(['square', 'polar']).optional().catch(undefined),
    range: z.number().min(1).max(6).optional(),
    show: z.object({ basis: z.boolean().optional(), square: z.boolean().optional(), eigen: z.boolean().optional(), det: z.boolean().optional() }).optional(),
    vectors: z.array(z.object({ x: z.number(), y: z.number(), label: z.string().max(12).optional() })).max(4).optional(),
    /** Draw v, Mv, M²v… for the first vector (Setosa's orbits). */
    iterate: z.number().int().min(0).max(20).optional(),
    /** How a matrix is reached from identity: straight (default) or turning (rotations keep their size). */
    interp: z.enum(['linear', 'rotate']).optional().catch(undefined),
  })
  .refine((s) => Boolean(s.matrix) !== Boolean(s.map), { message: 'a transform has a matrix or a map, not both' });

const DistSchema = z.object({
  type: z.enum(['normal', 'uniform', 'exponential', 'binomial', 'poisson', 'bernoulli', 'custom']),
  mu: Value.optional(),
  sigma: Value.optional(),
  /** exponential: the rate; poisson: the mean. */
  rate: Value.optional(),
  /** binomial: trials and success chance; bernoulli: the chance. */
  n: Value.optional(),
  p: Value.optional(),
  /** uniform: the interval. */
  a: Value.optional(),
  b: Value.optional(),
  /** custom: a density formula in x over a finite support. */
  pdf: z.string().max(200).optional(),
  support: z.tuple([z.number(), z.number()]).optional(),
  label: z.string().max(24).optional(),
});

/**
 * 8C (S-298): a distribution you sample from (Seeing Theory, R Psychologist,
 * icon arrays for base rates): a histogram builds up against the true density;
 * the central limit theorem (each draw a mean of n); a tail area shaded with
 * its probability; or a grid of people for a test and a base rate. The app
 * samples (seeded), bins and integrates; the model gives the distribution.
 */
export const DistributionLabSchema = z.object({
  kind: z.literal('distribution-lab'),
  ...common,
  params: Params,
  mode: z.enum(['sample', 'clt', 'tail', 'icons']),
  dist: DistSchema.optional(),
  /** A second distribution drawn beside the first (a treatment beside a control). */
  alt: DistSchema.optional(),
  /** clt: how many draws each mean averages. */
  n: Value.optional(),
  bins: z.number().int().min(8).max(40).optional(),
  seed: z.number().int().optional(),
  tail: z.object({ side: z.enum(['left', 'right', 'two']), at: Value, label: z.string().max(24).optional() }).optional(),
  icons: z
    .object({
      total: z.union([z.literal(100), z.literal(1000)]),
      prior: Value,
      hit: Value,
      falseAlarm: Value,
      /** The condition and the signal, e.g. ["has it", "tests positive"]. */
      labels: z.tuple([z.string().max(24), z.string().max(24)]).optional(),
    })
    .optional(),
});

export const VISUAL_KINDS = ['explorable', 'plot-lab', 'stepper', 'system-flow', 'memory-layout', 'scene-3d', 'graph', 'array', 'state-machine', 'timeline', 'sim-sandbox', 'zoom-stack', 'mini-lab', 'concept-map', 'contrast', 'derivation', 'computation-graph', 'transform', 'distribution-lab', 'matrix-view', 'phasor', 'composite', 'explorer'] as const;
// ---------- Visuals IV-b (8C): matrix view, phasor ----------

const MatrixId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'a matrix id is a plain name like A or QK').max(12);
const Short = z.string().max(24);

/**
 * Matrices as grids of numbers and colour (Jay Alammar's attention grids,
 * matrixmultiplication.xyz): up to three, each cell a number or a formula
 * over the sliders and i, j (its 0-based row and column). The app computes
 * the operation's result and its steps (a matmul cell by cell with the sum
 * written out; a softmax raw → exp → ÷ row sum); hand-written steps light
 * cells instead (a DP table: a cell and the cells it reads).
 */
export const MatrixViewSchema = z.object({
  kind: z.literal('matrix-view'),
  ...common,
  params: Params,
  matrices: z
    .array(
      z.object({
        id: MatrixId,
        label: z.string().max(40).optional(),
        rows: z.array(z.array(Value).min(1).max(24)).min(1).max(24),
        rowLabels: z.array(Short).max(24).optional(),
        colLabels: z.array(Short).max(24).optional(),
        /** seq: paper to accent (weights, probabilities); div: two hues, zero blank (signed values); none: numbers only. */
        scale: z.enum(['seq', 'div', 'none']).default('seq').catch('seq'),
        show: z.enum(['values', 'color', 'both']).default('both').catch('both'),
      }),
    )
    .min(1)
    .max(3),
  op: z
    .object({
      type: z.enum(['matmul', 'softmax-rows', 'scale', 'transpose', 'none']),
      a: MatrixId,
      b: MatrixId.optional(),
      /** The factor of a scale (default 1/√columns, attention's scaling). */
      by: Value.optional(),
      label: z.string().max(40).optional(),
    })
    .optional(),
  /** Hand-written steps: light rows, columns or cells of a matrix ("result" is the op's), each with a note. */
  steps: z
    .array(
      z.object({
        light: z.object({
          m: MatrixId,
          rows: z.array(z.number().int().min(0)).max(24).optional(),
          cols: z.array(z.number().int().min(0)).max(24).optional(),
          /** The first is the cell itself; the rest are the cells it reads. */
          cells: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(24).optional(),
        }),
        note: z.string().max(200).optional(),
      }),
    )
    .max(40)
    .optional(),
  /** Decimals shown (the app picks when left out). */
  digits: z.number().int().min(0).max(4).optional(),
});

/**
 * Rotating phasors and their sum (Jack Schaedler's circles and sines,
 * 3Blue1Brown's epicycles): a few phasors, a series in k, or a closed drawing
 * whose Fourier series the app computes. A wave view (the chain of circles,
 * the trace of the sum beside it) or a path view (epicycles drawing in 2D).
 */
export const PhasorSchema = z.object({
  kind: z.literal('phasor'),
  ...common,
  params: Params,
  phasors: z
    .array(z.object({ freq: Value, amp: Value, /** Degrees. */ phase: Value.default(0), label: z.string().max(16).optional() }))
    .min(1)
    .max(12)
    .optional(),
  /** Terms k = from, from + step, … to (at most 40), each with amp, freq and phase (degrees) as formulas in k and the sliders. */
  series: z
    .object({
      k: z.object({ from: z.number().int().min(-100).max(100), to: Value, step: z.number().int().min(1).max(10).default(1) }),
      amp: Value,
      freq: Value,
      phase: Value.optional(),
    })
    .optional(),
  /** A closed drawing, y up; the app takes its Fourier series. */
  points: z.array(z.tuple([z.number(), z.number()])).min(3).max(64).optional(),
  view: z.enum(['wave', 'path', 'both']).optional().catch(undefined),
  /** The curve to match, as a formula in t (one period of the base frequency is t from 0 to 1), drawn as a ghost. */
  target: z.string().max(200).optional(),
  /** Turns per second of the base frequency. */
  speed: z.number().positive().max(1).optional(),
  show: z.object({ circles: z.boolean().optional(), components: z.boolean().optional(), guide: z.boolean().optional() }).optional(),
});

export type VisualKind = (typeof VISUAL_KINDS)[number];

/** What models write that is close enough: `type` for `kind`, snake case, the 4B names. */
const ALIASES: Record<string, VisualKind> = {
  plot: 'plot-lab',
  plotlab: 'plot-lab',
  systemflow: 'system-flow',
  flow: 'system-flow',
  memorylayout: 'memory-layout',
  memory: 'memory-layout',
  scene3d: 'scene-3d',
  scene: 'scene-3d',
  '3d': 'scene-3d',
  statemachine: 'state-machine',
  fsm: 'state-machine',
  automaton: 'state-machine',
  gantt: 'timeline',
  pipeline: 'timeline',
  pipelinetimeline: 'timeline',
  sim: 'sim-sandbox',
  simulation: 'sim-sandbox',
  sandbox: 'sim-sandbox',
  simsandbox: 'sim-sandbox',
  zoom: 'zoom-stack',
  zoomstack: 'zoom-stack',
  lab: 'mini-lab',
  minilab: 'mini-lab',
  geometry: 'mini-lab',
  panels: 'composite',
  linked: 'composite',
  conceptexplorer: 'explorer',
  walkthrough: 'explorer',
  lesson: 'explorer',
  stages: 'explorer',
  conceptmap: 'concept-map',
  mindmap: 'concept-map',
  map: 'concept-map',
  bigpicture: 'concept-map',
  overview: 'concept-map',
  compare: 'contrast',
  comparison: 'contrast',
  versus: 'contrast',
  vs: 'contrast',
  derive: 'derivation',
  computationgraph: 'computation-graph',
  compgraph: 'computation-graph',
  backprop: 'computation-graph',
  circuit: 'computation-graph',
  lineartransform: 'transform',
  linearmap: 'transform',
  matrixtransform: 'transform',
  distribution: 'distribution-lab',
  distributionlab: 'distribution-lab',
  histogram: 'distribution-lab',
  sampling: 'distribution-lab',
  iconarray: 'distribution-lab',
  proof: 'derivation',
  equations: 'derivation',
  matrix: 'matrix-view',
  matrixview: 'matrix-view',
  matrices: 'matrix-view',
  matmul: 'matrix-view',
  heatmap: 'matrix-view',
  attention: 'matrix-view',
  phasors: 'phasor',
  fourier: 'phasor',
  epicycles: 'phasor',
  epicycle: 'phasor',
};

export function normalizeKind(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const spec = { ...(raw as Record<string, unknown>) };
  const kind = typeof spec.kind === 'string' ? spec.kind : typeof spec.type === 'string' ? spec.type : undefined;
  if (kind === undefined) return spec;
  const key = kind.toLowerCase().replace(/[\s_]/g, '-');
  const flat = key.replace(/-/g, '');
  spec.kind = (VISUAL_KINDS as readonly string[]).includes(key) ? key : (ALIASES[flat] ?? ALIASES[key] ?? key);
  if (spec.kind !== kind && spec.type === kind) delete spec.type;
  return mendShape(spec);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * 8C: the near misses the live check saw for the newest kinds, read the way the
 * model meant them (a node's "inputs" for "of", "edges" for the wiring, a
 * missing output, "distribution" with a "family", a missing mode). Nothing that
 * changes meaning: the app still computes every value itself.
 */
function mendShape(spec: Record<string, unknown>): Record<string, unknown> {
  if (spec.kind === 'computation-graph' && Array.isArray(spec.nodes)) {
    const params = Array.isArray(spec.params) ? spec.params.filter(isObj).map((p) => p.id) : [];
    const nodes = spec.nodes.map((n) => {
      if (!isObj(n)) return n;
      const m = { ...n };
      for (const alt of ['inputs', 'from', 'args']) if (m.of === undefined && Array.isArray(m[alt])) m.of = m[alt];
      if (m.op === 'input' && m.param === undefined && m.value === undefined) {
        const ref = typeof m.expr === 'string' ? m.expr : m.id;
        if (params.includes(ref)) m.param = ref;
      }
      if (m.op === undefined) m.op = m.param !== undefined || params.includes(m.id) ? 'input' : typeof m.value === 'number' ? 'const' : m.op;
      if (m.op === 'input' && m.param === undefined && params.includes(m.id) && m.value === undefined) m.param = m.id;
      return m;
    });
    if (Array.isArray(spec.edges)) {
      for (const e of spec.edges.filter(isObj)) {
        const to = nodes.find((n) => isObj(n) && n.id === e.to) as Record<string, unknown> | undefined;
        if (!to || typeof e.from !== 'string') continue;
        const of = Array.isArray(to.of) ? (to.of as unknown[]) : [];
        if (!of.includes(e.from)) to.of = [...of, e.from];
      }
      delete spec.edges;
    }
    spec.nodes = nodes;
    if (typeof spec.output !== 'string') {
      const used = new Set(nodes.flatMap((n) => (isObj(n) && Array.isArray(n.of) ? n.of : [])));
      const last = [...nodes].reverse().find((n) => isObj(n) && typeof n.id === 'string' && !used.has(n.id));
      if (isObj(last)) spec.output = last.id;
    }
  }
  if (spec.kind === 'distribution-lab') {
    if (spec.dist === undefined && isObj(spec.distribution)) (spec.dist = spec.distribution), delete spec.distribution;
    if (isObj(spec.dist)) {
      const d = { ...spec.dist };
      for (const alt of ['family', 'name', 'distribution']) if (d.type === undefined && typeof d[alt] === 'string') d.type = d[alt];
      if (typeof d.type === 'string') d.type = ({ gaussian: 'normal', norm: 'normal', exp: 'exponential' } as Record<string, string>)[d.type.toLowerCase()] ?? d.type.toLowerCase();
      if (d.mu === undefined && d.mean !== undefined) d.mu = d.mean;
      if (d.sigma === undefined && (d.sd ?? d.std) !== undefined) d.sigma = d.sd ?? d.std;
      spec.dist = d;
    }
    const sampling = isObj(spec.sampling) ? spec.sampling : undefined;
    if (spec.n === undefined && sampling && (typeof sampling.size === 'string' || typeof sampling.size === 'number')) spec.n = sampling.size;
    if (typeof spec.mode !== 'string' || !['sample', 'clt', 'tail', 'icons'].includes(spec.mode)) {
      spec.mode = spec.icons ? 'icons' : spec.tail ? 'tail' : spec.n !== undefined || sampling?.statistic === 'mean' ? 'clt' : 'sample';
    }
  }
  return spec;
}

const SINGLE = [ExplorableSchema, PlotLabSchema, StepperSchema, SystemFlowSchema, MemoryLayoutSchema, Scene3dSchema, GraphVisualSchema, ArrayVisualSchema, StateMachineSchema, TimelineSchema, SimSandboxSchema, ZoomStackSchema, MiniLabSchema, ConceptMapSchema, DerivationSchema, ComputationGraphSchema, TransformSchema, DistributionLabSchema, MatrixViewSchema, PhasorSchema] as const;

/** One panel of a composite: any kind but a composite. */
export const PanelSpecSchema = z.preprocess(normalizeKind, z.discriminatedUnion('kind', SINGLE));
export type PanelSpec = z.infer<typeof PanelSpecSchema>;

// ---------- composite (5D) ----------

/**
 * A22: two or three panels of other kinds, laid out by the app, linked: the
 * composite's sliders feed every panel's formulas and one player steps every
 * stepped panel (each stops at its own last step).
 */
export const CompositeSchema = z.object({
  kind: z.literal('composite'),
  ...common,
  params: Params,
  layout: z.enum(['row', 'column']).optional().catch(undefined),
  panels: z.array(PanelSpecSchema).min(2).max(3),
});

// ---------- explorer (6C, S-215) ----------

/**
 * S-215: a large visual system: a whole concept in three to seven stages. Each
 * stage is a full visual of another kind with a few sentences on what to see
 * and one thing to try; the explorer's sliders carry across every stage, so a
 * value set early is the value seen later. The app lays it out wide: a rail of
 * the stages, the stage's figure large, its words beside it.
 */
export const ExplorerSchema = z.object({
  kind: z.literal('explorer'),
  ...common,
  params: Params,
  stages: z
    .array(
      z.object({
        title: z.string().min(1).max(70),
        text: z.string().max(700).default(''),
        /** One thing to do or notice at this stage. */
        task: z.string().max(240).optional(),
        panel: PanelSpecSchema,
      }),
    )
    .min(3)
    .max(7),
});

// A contrast holds pictures of other kinds, so it is not a panel itself.
export const VisualSpecSchema = z.preprocess(normalizeKind, z.discriminatedUnion('kind', [...SINGLE, ContrastSchema, CompositeSchema, ExplorerSchema]));

export type VisualSpec = z.infer<typeof VisualSpecSchema>;
export type StateMachineVisual = z.infer<typeof StateMachineSchema>;
export type TimelineVisual = z.infer<typeof TimelineSchema>;
export type SimSandboxVisual = z.infer<typeof SimSandboxSchema>;
export type ZoomStackVisual = z.infer<typeof ZoomStackSchema>;
export type MiniLabVisual = z.infer<typeof MiniLabSchema>;
export type CompositeVisual = z.infer<typeof CompositeSchema>;
export type ExplorerVisual = z.infer<typeof ExplorerSchema>;
export type ConceptMapVisual = z.infer<typeof ConceptMapSchema>;
export type ContrastVisual = z.infer<typeof ContrastSchema>;
export type DerivationVisual = z.infer<typeof DerivationSchema>;
export type ComputationGraphVisual = z.infer<typeof ComputationGraphSchema>;
export type TransformVisual = z.infer<typeof TransformSchema>;
export type DistributionLabVisual = z.infer<typeof DistributionLabSchema>;
export type Dist = z.infer<typeof DistSchema>;
export type MatrixViewVisual = z.infer<typeof MatrixViewSchema>;
export type PhasorVisual = z.infer<typeof PhasorSchema>;
export type GraphVisual = z.infer<typeof GraphVisualSchema>;
export type ArrayVisual = z.infer<typeof ArrayVisualSchema>;
export type PlotLabVisual = z.infer<typeof PlotLabSchema>;
export type ExplorableVisual = z.infer<typeof ExplorableSchema>;
export type StepperVisual = z.infer<typeof StepperSchema>;
export type SystemFlowVisual = z.infer<typeof SystemFlowSchema>;
export type MemoryLayoutVisual = z.infer<typeof MemoryLayoutSchema>;
export type Scene3dVisual = z.infer<typeof Scene3dSchema>;
export type SceneObject = z.infer<typeof SceneObjectSchema>;
