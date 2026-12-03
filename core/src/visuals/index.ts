import { compileValue, type Env } from './formula';
import { placeLayout } from './bytes';
import { checkFlowPaths } from './flow';
import { VisualSpecSchema, type Param, type VisualSpec } from './schema';
import { checkScene, sceneNames, sceneValues } from './space';
import { labPointNames, panelWithShared, SIM_INIT_NAMES, SIM_RULE_NAMES } from './simulate';
import type { PanelSpec } from './schema';
import { checkConceptMap, checkDerivation } from './concept';
import { checkComputationGraph, checkDistributionLab, checkTransform } from './maths';
import { checkMatrixView, checkPhasor } from './matrix';

export * from './schema';
export * from './formula';
export * from './flow';
export * from './bytes';
export * from './space';
export * from './steps';
export * from './prompt';
export * from './samples';
export * from './preferences';
export * from './simulate';

/** Starting values of a spec's sliders. */
export function paramEnv(params: readonly Param[] | undefined): Env {
  const env: Env = {};
  for (const p of params ?? []) env[p.id] = clampParam(p, p.value ?? (p.min + p.max) / 2);
  return env;
}

export function clampParam(p: Param, v: number): number {
  return Math.min(Math.max(v, Math.min(p.min, p.max)), Math.max(p.min, p.max));
}

/** Throws a plain-words error if a formula does not compile with these names. */
function check(where: string, value: number | string | undefined, names: readonly string[]) {
  if (value === undefined) return;
  try {
    compileValue(value, names);
  } catch (error) {
    throw new Error(`${where} "${value}": ${(error as Error).message}`);
  }
}

function checkParams(params: readonly Param[] | undefined, reserved: string[] = []) {
  const seen = new Set<string>();
  for (const p of params ?? []) {
    if (seen.has(p.id)) throw new Error(`slider ${p.id} appears twice`);
    if (reserved.includes(p.id)) throw new Error(`slider id ${p.id} is reserved; pick another name`);
    if (!(p.max > p.min)) throw new Error(`slider ${p.id}: max must be above min`);
    seen.add(p.id);
  }
}

/** Checks what the schema cannot: references between parts and every formula. */
function checkSpec(spec: VisualSpec | PanelSpec): void {
  switch (spec.kind) {
    case 'computation-graph':
      return checkComputationGraph(spec);
    case 'transform':
      return checkTransform(spec);
    case 'distribution-lab':
      return checkDistributionLab(spec);
    case 'concept-map':
      return checkConceptMap(spec);
    case 'derivation':
      return checkDerivation(spec);
    case 'matrix-view':
      checkParams(spec.params);
      return checkMatrixView(spec);
    case 'phasor':
      checkParams(spec.params);
      return checkPhasor(spec);
    case 'contrast':
      for (const side of [spec.a, spec.b]) if (side.picture) checkSpec(side.picture);
      return;
    case 'graph': {
      const ids = new Set(spec.nodes.map((n) => n.id));
      const stray = spec.edges.find((e) => !ids.has(e.from) || !ids.has(e.to));
      if (stray) throw new Error(`edge ${stray.from}→${stray.to} names an unknown node`);
      return;
    }
    case 'array':
      return;
    case 'plot-lab': {
      checkParams(spec.params, ['x', 'y', 't']);
      const ps = (spec.params ?? []).map((p) => p.id);
      if (!(spec.x.max > spec.x.min)) throw new Error('x: max must be above min');
      if (!spec.series.length && !spec.field && !spec.heat) throw new Error('a plot needs a series, a field or a heat map');
      for (const s of spec.series) {
        if (!s.fn && !s.points && !s.parametric) throw new Error('each series needs fn, points or parametric');
        check('fn', s.fn, ['x', ...ps]);
        if (s.parametric) {
          check('parametric x', s.parametric.x, ['t', ...ps]);
          check('parametric y', s.parametric.y, ['t', ...ps]);
        }
      }
      if (spec.field) {
        check('field dx', spec.field.dx, ['x', 'y', ...ps]);
        check('field dy', spec.field.dy, ['x', 'y', ...ps]);
      }
      check('heat', spec.heat?.fn, ['x', 'y', ...ps]);
      for (const m of spec.marks ?? []) {
        check('mark x', m.x, ps);
        check('mark y', m.y, ps);
      }
      return;
    }
    case 'explorable': {
      const toggles = (spec.toggles ?? []).map((t) => t.id);
      checkParams(spec.params, ['x']);
      const names = [...spec.params.map((p) => p.id), ...toggles];
      for (const d of spec.derived ?? []) {
        check(`derived ${d.id}`, d.expr, names);
        names.push(d.id);
      }
      for (const r of spec.readouts) check(`readout ${r.label}`, r.expr, names);
      if (spec.chart) {
        check('chart x min', spec.chart.x.min, names);
        check('chart x max', spec.chart.x.max, names);
        for (const s of spec.chart.series) check('chart fn', s.fn, ['x', ...names]);
        for (const m of spec.chart.marks ?? []) {
          check('mark x', m.x, names);
          check('mark y', m.y, names);
        }
      }
      if (!spec.readouts.length && !spec.chart) throw new Error('an explorable needs readouts or a chart');
      return;
    }
    case 'stepper': {
      const lines = spec.code?.lines.length ?? 0;
      const bad = spec.frames.findIndex((f) => f.line !== undefined && f.line > lines);
      if (bad >= 0) throw new Error(`frame ${bad + 1} points at line ${spec.frames[bad]!.line}, past the code`);
      return;
    }
    case 'system-flow': {
      checkParams(spec.params);
      const ps = (spec.params ?? []).map((p) => p.id);
      const ids = new Set<string>();
      for (const n of spec.nodes) {
        if (ids.has(n.id)) throw new Error(`node ${n.id} appears twice`);
        ids.add(n.id);
      }
      const groups = new Set((spec.groups ?? []).map((g) => g.id));
      const lost = spec.nodes.find((n) => n.group && !groups.has(n.group));
      if (lost) throw new Error(`node ${lost.id} names an unknown group ${lost.group}`);
      const stray = spec.links.find((l) => !ids.has(l.from) || !ids.has(l.to));
      if (stray) throw new Error(`link ${stray.from}→${stray.to} names an unknown node`);
      for (const l of spec.links) {
        check(`capacity of ${l.from}→${l.to}`, l.capacity, ps);
        check(`latency of ${l.from}→${l.to}`, l.latency, ps);
      }
      for (const f of spec.flows) {
        const off = f.path.find((id) => !ids.has(id));
        if (off) throw new Error(`flow ${f.label ?? ''} passes an unknown node ${off}`.replace('  ', ' '));
        check(`rate of ${f.label ?? 'a flow'}`, f.rate, ps);
      }
      const path = checkFlowPaths(spec);
      if (path) throw new Error(path);
      return;
    }
    case 'memory-layout': {
      for (const l of spec.layouts) {
        const placed = placeLayout(l);
        if (placed.total > 2048) throw new Error(`layout ${l.name} is ${placed.total} bytes; draw at most 2048`);
      }
      const names = new Set(spec.layouts.flatMap((l) => l.fields.map((f) => f.name)));
      const odd = (spec.accesses ?? []).find((a) => a.field && !names.has(a.field));
      if (odd) throw new Error(`access names an unknown field ${odd.field}`);
      const blank = (spec.accesses ?? []).find((a) => !a.field && a.offset === undefined);
      if (blank) throw new Error('each access needs a field or an offset');
      return;
    }
    case 'scene-3d': {
      checkParams(spec.params);
      const names = sceneNames(spec);
      const scene = checkScene(spec);
      if (scene) throw new Error(scene);
      for (const o of spec.objects) for (const v of sceneValues(o)) check(`${o.type} ${o.id ?? ''}`.trim(), v, names);
      return;
    }
    case 'state-machine': {
      const ids = new Set<string>();
      for (const s of spec.states) {
        if (ids.has(s.id)) throw new Error(`state ${s.id} appears twice`);
        ids.add(s.id);
      }
      if (spec.start && !ids.has(spec.start)) throw new Error(`the start state ${spec.start} is not one of the states`);
      const stray = spec.transitions.find((t) => !ids.has(t.from) || !ids.has(t.to));
      if (stray) throw new Error(`transition ${stray.from}→${stray.to} names an unknown state`);
      return;
    }
    case 'timeline': {
      const lanes = new Set(spec.lanes.map((l) => l.id));
      const lost = spec.spans.find((s) => !lanes.has(s.lane));
      if (lost) throw new Error(`a span names an unknown lane ${lost.lane}`);
      const empty = spec.spans.find((s) => !(s.end > s.start));
      if (empty) throw new Error(`span ${empty.label ?? ''} on ${empty.lane}: end must be after start`.replace('  ', ' '));
      return;
    }
    case 'sim-sandbox': {
      checkParams(spec.params, [...new Set([...SIM_INIT_NAMES, ...SIM_RULE_NAMES])]);
      const ps = (spec.params ?? []).map((p) => p.id);
      for (const [k, v] of Object.entries(spec.init)) check(`init ${k}`, v, [...SIM_INIT_NAMES, ...ps]);
      for (const [k, v] of Object.entries(spec.rules)) check(`rule ${k}`, v, [...SIM_RULE_NAMES, ...ps]);
      return;
    }
    case 'mini-lab': {
      const points = labPointNames(spec);
      const letters = new Set(spec.points.map((p) => p.id));
      if (letters.size !== spec.points.length) throw new Error('two points share a letter');
      checkParams(spec.params, ['x', ...points]);
      const names = [...(spec.params ?? []).map((p) => p.id), ...points];
      for (const d of spec.derived ?? []) {
        if (names.includes(d.id)) throw new Error(`derived ${d.id}: the name is already taken`);
        check(`derived ${d.id}`, d.expr, names);
        names.push(d.id);
      }
      const place = (what: string, at: string | [number | string, number | string]) => {
        if (typeof at === 'string') {
          if (!letters.has(at)) throw new Error(`${what}: there is no point ${at}`);
          return;
        }
        check(`${what} x`, at[0], names);
        check(`${what} y`, at[1], names);
      };
      spec.shapes.forEach((shape, i) => {
        const what = `shape ${i + 1} (${shape.type})`;
        if (shape.type === 'segment' || shape.type === 'vector') {
          place(what, shape.from);
          place(what, shape.to);
        } else if (shape.type === 'line') shape.through.forEach((p) => place(what, p));
        else if (shape.type === 'circle') {
          place(what, shape.center);
          check(`${what} r`, shape.r, names);
        } else if (shape.type === 'polygon') shape.points.forEach((p) => place(what, p));
        else if (shape.type === 'curve') check(`${what} fn`, shape.fn, ['x', ...names]);
        else place(what, shape.at);
      });
      for (const r of spec.readouts) check(`readout ${r.label}`, r.expr, names);
      if (spec.goal) check('goal', spec.goal.expr, names);
      if (!(spec.view.x[1] > spec.view.x[0]) || !(spec.view.y[1] > spec.view.y[0])) throw new Error('view: max must be above min');
      return;
    }
    case 'zoom-stack': {
      const bad = spec.levels.findIndex((l) => l.focus !== undefined && l.focus >= l.parts.length);
      if (bad >= 0) throw new Error(`level ${bad + 1} focuses part ${spec.levels[bad]!.focus}, but it has ${spec.levels[bad]!.parts.length}`);
      return;
    }
    case 'explorer': {
      checkParams(spec.params);
      const shared = new Set((spec.params ?? []).map((p) => p.id));
      spec.stages.forEach((stage, n) => {
        const clash = (('params' in stage.panel ? stage.panel.params : undefined) ?? []).find((p) => shared.has(p.id));
        if (clash) throw new Error(`stage ${n + 1}: slider ${clash.id} is already shared by the explorer; leave it out of the stage`);
        try {
          checkSpec(panelWithShared(stage.panel, spec.params));
        } catch (error) {
          throw new Error(`stage ${n + 1} (${stage.panel.kind}): ${(error as Error).message}`);
        }
      });
      return;
    }
    case 'composite': {
      checkParams(spec.params);
      const shared = new Set((spec.params ?? []).map((p) => p.id));
      spec.panels.forEach((panel, i) => {
        const clash = (('params' in panel ? panel.params : undefined) ?? []).find((p) => shared.has(p.id));
        if (clash) throw new Error(`panel ${i + 1}: slider ${clash.id} is already shared by the composite; leave it out of the panel`);
        try {
          checkSpec(panelWithShared(panel, spec.params));
        } catch (error) {
          throw new Error(`panel ${i + 1} (${panel.kind}): ${(error as Error).message}`);
        }
      });
      return;
    }
  }
}

/** Parses a ```visual block's body. Returns the error in plain words instead of throwing. */
export function parseVisual(source: string): { ok: true; spec: VisualSpec } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  let parsed = VisualSpecSchema.safeParse(raw);
  // S-292: what the schema can mend by itself (a label a few characters long, a number past its range, a lane named by a string) is mended, not refused.
  for (let pass = 0; pass < 2 && !parsed.success && mend(raw, parsed.error.issues); pass++) parsed = VisualSpecSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.') || 'spec'}: ${i.message}`).slice(0, 3).join('; ') };
  try {
    checkSpec(parsed.data);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  return { ok: true, spec: parsed.data };
}
export * from './salvage';

/**
 * S-292: mends, in place, the issues a model's spec often has that change
 * nothing about its meaning: a string over its length (cut, with an
 * ellipsis), a number or a list past its range (clamped, cut), a timeline lane
 * written as its name. True when anything changed.
 */
function mend(raw: unknown, issues: readonly { code: string; path: readonly PropertyKey[]; maximum?: unknown; minimum?: unknown; origin?: string; expected?: string }[]): boolean {
  let changed = false;
  for (const issue of issues) {
    const path = [...issue.path];
    const key = path.pop();
    let parent: unknown = raw;
    for (const p of path) parent = parent && typeof parent === 'object' ? (parent as Record<PropertyKey, unknown>)[p] : undefined;
    if (!parent || typeof parent !== 'object' || key === undefined) continue;
    const holder = parent as Record<PropertyKey, unknown>;
    const value = holder[key];
    const max = Number(issue.maximum);
    const min = Number(issue.minimum);
    if (issue.code === 'too_big' && typeof value === 'string' && max > 1) holder[key] = `${value.slice(0, max - 1).trimEnd()}…`;
    else if (issue.code === 'too_big' && typeof value === 'number' && Number.isFinite(max)) holder[key] = max;
    else if (issue.code === 'too_small' && typeof value === 'number' && Number.isFinite(min)) holder[key] = min;
    else if (issue.code === 'too_big' && Array.isArray(value) && max >= 1) holder[key] = value.slice(0, max);
    else if (issue.code === 'invalid_type' && typeof value === 'string' && path.at(-1) === 'lanes') holder[key] = { id: value };
    else continue;
    changed = true;
  }
  return changed;
}
export * from './concept';
export * from './maths';
export * from './matrix';
