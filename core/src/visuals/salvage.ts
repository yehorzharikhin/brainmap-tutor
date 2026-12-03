import { parseVisual } from './index';
import { panelWithShared } from './simulate';
import type { PanelSpec, VisualSpec } from './schema';

/**
 * S-292: what can still be drawn of a visual that does not validate, so the
 * learner never sees an error or raw JSON. A stage or panel written without
 * its wrapper (the panel's fields on the stage itself, or under `visual` or
 * `spec`) is put back where it belongs; then the parts that validate are kept:
 * an explorer with at least three good stages stays an explorer, a composite
 * with two good panels stays a composite; otherwise the first good part is
 * drawn alone, with the shared sliders it needs. Null when nothing can be.
 */
export function salvageVisual(source: string): { spec: VisualSpec; dropped: number } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const spec = raw as Record<string, unknown>;
  const kind = String(spec.kind ?? spec.type ?? '').toLowerCase();
  const shared = Array.isArray(spec.params) ? spec.params : undefined;
  const valid = (candidate: unknown): VisualSpec | null => {
    const parsed = parseVisual(JSON.stringify(candidate));
    return parsed.ok ? parsed.spec : null;
  };
  // A part checked as it would be drawn: on its own, with the shared sliders.
  const alone = (panel: unknown): PanelSpec | null => {
    if (!panel || typeof panel !== 'object') return null;
    const p = valid(shared ? { ...(panel as object), params: [...shared, ...(((panel as { params?: unknown[] }).params) ?? [])] } : panel);
    return p && p.kind !== 'composite' && p.kind !== 'explorer' ? (p as PanelSpec) : null;
  };
  const strip = (panel: PanelSpec): PanelSpec => {
    if (!shared || !('params' in panel) || !panel.params) return panel;
    const ids = new Set((shared as { id?: string }[]).map((p) => p.id));
    const own = panel.params.filter((p) => !ids.has(p.id));
    return { ...panel, params: own.length ? own : undefined } as PanelSpec;
  };

  if (kind === 'explorer' || Array.isArray(spec.stages)) {
    const stages = (Array.isArray(spec.stages) ? spec.stages : []) as Record<string, unknown>[];
    const good: { stage: Record<string, unknown>; panel: PanelSpec }[] = [];
    // Explorer-level formulas the stages lean on (models put `derived` there).
    const lifted = { ...(Array.isArray(spec.derived) ? { derived: spec.derived } : {}), ...(Array.isArray(spec.toggles) ? { toggles: spec.toggles } : {}) };
    let last: PanelSpec | null = null;
    for (const stage of stages) {
      if (!stage || typeof stage !== 'object') continue;
      const { title, text, caption, description, task, panel, visual, spec: inner, ...rest } = stage;
      const inline = Object.keys(rest).length ? { kind: rest.kind ?? rest.type ?? kindOf(rest), ...rest } : null;
      const candidate = (panel ?? visual ?? inner ?? (inline?.kind ? inline : null)) as Record<string, unknown> | null;
      const withLifted = candidate && (candidate.kind ?? candidate.type) === 'explorable' ? { ...lifted, ...candidate } : candidate;
      // A stage with words only means the figure before it, seen again with new words.
      const ok: PanelSpec | null = withLifted ? alone(withLifted) : last;
      if (!ok) continue;
      last = ok;
      good.push({ stage: { title: String(title ?? ok.title ?? 'Stage').slice(0, 70), text: String(text ?? caption ?? description ?? '').slice(0, 700), ...(task ? { task: String(task).slice(0, 240) } : {}) }, panel: strip(ok) });
    }
    if (good.length >= 3) {
      const explorer = valid({ ...spec, kind: 'explorer', stages: good.slice(0, 7).map((g) => ({ ...g.stage, panel: g.panel })) });
      if (explorer) return { spec: explorer, dropped: stages.length - Math.min(7, good.length) };
    }
    if (good.length >= 2) {
      const composite = valid({ kind: 'composite', title: spec.title, caption: spec.caption, params: shared, panels: good.slice(0, 3).map((g) => g.panel) });
      if (composite) return { spec: composite, dropped: stages.length - Math.min(3, good.length) };
    }
    if (good.length) return { spec: { ...panelWithShared(good[0]!.panel, shared as never), title: (spec.title as string | undefined) ?? good[0]!.panel.title } as VisualSpec, dropped: stages.length - 1 };
    return null;
  }
  if (kind === 'composite' || Array.isArray(spec.panels)) {
    const panels = (Array.isArray(spec.panels) ? spec.panels : []).map(alone).filter((p): p is PanelSpec => Boolean(p));
    if (panels.length >= 2) {
      const composite = valid({ ...spec, kind: 'composite', panels: panels.slice(0, 3).map(strip) });
      if (composite) return { spec: composite, dropped: (spec.panels as unknown[]).length - Math.min(3, panels.length) };
    }
    if (panels.length) return { spec: panels[0]! as VisualSpec, dropped: (spec.panels as unknown[]).length - 1 };
  }
  return null;
}

/** The kind a panel written without one most likely is, from its fields. */
function kindOf(fields: Record<string, unknown>): string | undefined {
  if ('readouts' in fields || 'chart' in fields) return 'explorable';
  if ('series' in fields || 'field' in fields || 'heat' in fields) return 'plot-lab';
  if ('nodes' in fields && 'edges' in fields) return 'graph';
  if ('frames' in fields || 'code' in fields) return 'stepper';
  if ('items' in fields) return 'array';
  if ('states' in fields && 'transitions' in fields) return 'state-machine';
  if ('lanes' in fields) return 'timeline';
  if ('levels' in fields) return 'zoom-stack';
  if ('points' in fields && 'shapes' in fields) return 'mini-lab';
  return undefined;
}
