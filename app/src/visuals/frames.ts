import type { ArrayVisual, GraphVisual } from '@brain/core';

type FrameOf<S> = S extends GraphVisual ? NonNullable<GraphVisual['start']> : S extends ArrayVisual ? NonNullable<ArrayVisual['start']> : never;
export type FrameState<S extends GraphVisual | ArrayVisual> = FrameOf<S>;

/**
 * The state of a graph or array at step `index` (-1 = before any step): a
 * frame lists only what changes, so later frames inherit what earlier ones set.
 */
export function frameAt<S extends GraphVisual | ArrayVisual>(spec: S, index: number): FrameState<S> {
  let state: Record<string, unknown> = { ...(spec.start ?? {}) };
  const steps = (spec.steps ?? []) as Record<string, unknown>[];
  for (let i = 0; i <= index && i < steps.length; i++) {
    const { caption: _caption, ...rest } = steps[i]!;
    state = { ...state, ...rest };
  }
  return state as FrameState<S>;
}
