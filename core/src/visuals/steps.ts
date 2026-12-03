import { timelineSteps } from './simulate';
import { conceptLevels } from './concept';
import { graphSteps } from './maths';
import { matrixSteps } from './matrix';
import type { PanelSpec, StepperVisual, VisualSpec } from './schema';

type Scalar = string | number | boolean | null;
type Cell = string | number | null;

export interface StepperState {
  caption?: string;
  line?: number;
  vars: Record<string, Scalar>;
  /** Names whose value changed in this frame. */
  changed: string[];
  items?: Array<string | number>;
  highlight: number[];
  done: number[];
  pointers: Array<{ label: string; index: number }>;
  cells?: Cell[][];
  /** Cells written in this frame. */
  written: Array<[number, number]>;
  mark: Array<[number, number]>;
  out: string[];
}

/**
 * The stepper's state at frame `index` (-1 = before the first frame).
 * Variables, the array and table writes carry forward; marks, the caption and
 * the line belong to their frame.
 */
export function stepperAt(spec: StepperVisual, index: number): StepperState {
  const state: StepperState = {
    vars: { ...(spec.vars ?? {}) },
    changed: [],
    items: spec.items ? [...spec.items] : undefined,
    highlight: [],
    done: [],
    pointers: [],
    cells: spec.table ? spec.table.cells.map((r) => [...r]) : undefined,
    written: [],
    mark: [],
    out: [],
  };
  for (let i = 0; i <= index && i < spec.frames.length; i++) {
    const f = spec.frames[i]!;
    const last = i === index;
    state.changed = [];
    state.written = [];
    if (f.vars) {
      for (const [k, v] of Object.entries(f.vars)) {
        if (state.vars[k] !== v) state.changed.push(k);
        state.vars[k] = v;
      }
    }
    if (f.items) state.items = [...f.items];
    if (f.highlight) state.highlight = f.highlight;
    if (f.done) state.done = f.done;
    if (f.pointers) state.pointers = f.pointers;
    if (f.set) {
      state.cells ??= [];
      for (const [r, c, v] of f.set) {
        while (state.cells.length <= r) state.cells.push([]);
        const row = state.cells[r]!;
        while (row.length <= c) row.push(null);
        row[c] = v;
        state.written.push([r, c]);
      }
    }
    if (f.out) state.out.push(f.out);
    if (last) {
      state.caption = f.caption;
      state.line = f.line;
      state.mark = f.mark ?? [];
    }
  }
  return state;
}

/** How many steps a spec has (0 when it is not stepped). */
export function stepCount(spec: VisualSpec | PanelSpec): number {
  switch (spec.kind) {
    case 'state-machine':
      return spec.input?.length ?? 0;
    case 'timeline':
      return timelineSteps(spec);
    case 'zoom-stack':
      return spec.levels.length - 1;
    // 8C: a concept map is walked from its root one level at a time (before the walk, all of it shows).
    case 'concept-map':
      return conceptLevels(spec) + 1;
    // 8C: a computation graph: forward one operation a step, then backward.
    case 'computation-graph':
      return graphSteps(spec);
    // A matrix view steps through its op (a product cell by cell, a softmax in three stages) or its own lit cells.
    case 'matrix-view':
      return matrixSteps(spec).length;

    case 'composite':
      return Math.max(0, ...spec.panels.map((p) => stepCount(p)));
    case 'explorer':
      // Each stage steps on its own; the explorer as a whole has stages, not steps.
      return 0;
    case 'graph':
    case 'array':
      return spec.steps?.length ?? 0;
    case 'stepper':
      return spec.frames.length;
    case 'memory-layout':
      return spec.accesses?.length ?? 0;
    default:
      return 0;
  }
}

/** A composite panel's own step for the shared one: it stops at its last step (-1 = before the first). */
export function panelStep(panel: VisualSpec | PanelSpec, step: number): number {
  const n = stepCount(panel);
  return n === 0 || step < 0 ? -1 : Math.min(step, n - 1);
}
