import { compositeParams, matrixStepCaption, panelStep, panelWithShared, paramEnv, parseVisual, runMachine, salvageVisual, stepCount, type CompositeVisual, type Env, type ExplorerVisual, type PanelSpec, type VisualSpec } from '@brain/core';
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrayFigure } from './ArrayFigure';
import { Player, Sliders } from './controls';
import { ExplorableFigure } from './ExplorableFigure';
import { frameAt } from './frames';
import { GraphFigure } from './GraphFigure';
import { MemoryLayoutFigure } from './MemoryLayoutFigure';
import { PlotLabFigure } from './PlotLabFigure';
import { SceneFigure } from './SceneFigure';
import { StepperFigure } from './StepperFigure';
import { SystemFlowFigure } from './SystemFlowFigure';
import { SimSandboxFigure } from './SimSandboxFigure';
import { StateMachineFigure } from './StateMachineFigure';
import { TimelineFigure } from './TimelineFigure';
import { MiniLabFigure } from './MiniLabFigure';
import { ZoomStackFigure } from './ZoomStackFigure';
import { ConceptMapFigure } from './ConceptMapFigure';
import { ContrastFigure } from './ContrastFigure';
import { DerivationFigure } from './DerivationFigure';
import { ComputationGraphFigure } from './ComputationGraphFigure';
import { TransformFigure } from './TransformFigure';
import { DistributionLabFigure } from './DistributionLabFigure';
import { MatrixViewFigure } from './MatrixViewFigure';
import { PhasorFigure } from './PhasorFigure';
// The newer kinds' sheets load with the figures, not at start: only `.vz-` and `.dk-` rules, which no sheet after them touches.
import '../styles/visuals-concept.css';
import '../styles/visuals-maths.css';
import '../styles/visuals-matrix.css';

interface FigureProps<S> {
  spec: S;
  step: number;
  env: Env;
  setStep: (n: number) => void;
}

/**
 * The visual-type registry (ADR 0010 point 3, ADR 0012): one renderer per
 * kind of spec. To add a kind: its schema and prompt line in
 * `core/src/visuals/`, a figure here, its examples on /design, and a test.
 */
const FIGURES: { [K in VisualSpec['kind']]: (p: FigureProps<Extract<VisualSpec, { kind: K }>>) => ReactNode } = {
  graph: ({ spec, step }) => <GraphFigure spec={spec} frame={frameAt(spec, step)} />,
  array: ({ spec, step }) => <ArrayFigure spec={spec} frame={frameAt(spec, step)} />,
  'plot-lab': ({ spec, env }) => <PlotLabFigure spec={spec} env={env} />,
  explorable: ({ spec, env }) => <ExplorableFigure spec={spec} env={env} />,
  stepper: ({ spec, step }) => <StepperFigure spec={spec} step={step} />,
  'system-flow': ({ spec, env }) => <SystemFlowFigure spec={spec} env={env} />,
  'memory-layout': ({ spec, step, setStep }) => <MemoryLayoutFigure spec={spec} step={step} onLayout={() => setStep(-1)} />,
  'scene-3d': ({ spec, env }) => <SceneFigure spec={spec} env={env} />,
  'state-machine': ({ spec, step }) => <StateMachineFigure spec={spec} step={step} />,
  timeline: ({ spec, step }) => <TimelineFigure spec={spec} step={step} />,
  'sim-sandbox': ({ spec, env }) => <SimSandboxFigure spec={spec} env={env} />,
  'zoom-stack': ({ spec, step, setStep }) => <ZoomStackFigure spec={spec} step={step} setStep={setStep} />,
  'mini-lab': ({ spec, env }) => <MiniLabFigure spec={spec} env={env} />,
  'concept-map': ({ spec, step }) => <ConceptMapFigure spec={spec} step={step} />,
  // A contrast's pictures are small figures of other kinds, each with its own steps and sliders.
  contrast: ({ spec }) => <ContrastFigure spec={spec} picture={(panel) => <StagePanel panel={panel} shared={{}} sharedIds={[]} look={panel.style ?? spec.style} />} />,
  derivation: ({ spec }) => <DerivationFigure spec={spec} />,
  'computation-graph': ({ spec, step, env }) => <ComputationGraphFigure spec={spec} step={step} env={env} />,
  transform: ({ spec, env }) => <TransformFigure spec={spec} env={env} />,
  'distribution-lab': ({ spec, env }) => <DistributionLabFigure spec={spec} env={env} />,
  'matrix-view': ({ spec, step, env }) => <MatrixViewFigure spec={spec} step={step} env={env} />,
  phasor: ({ spec, env }) => <PhasorFigure spec={spec} env={env} />,
  composite: ({ spec, step, env, setStep }) => <CompositeFigure spec={spec} step={step} env={env} setStep={setStep} />,
  explorer: ({ spec, env }) => <ExplorerFigure spec={spec} env={env} />,
};

/**
 * A22: the panels of a composite, side by side (or stacked), each drawn by
 * its own figure with the composite's sliders and one shared step; each
 * panel keeps its title and its own step caption, and may have its own style.
 */
function CompositeFigure({ spec, step, env, setStep }: FigureProps<CompositeVisual>) {
  // Stacked unless asked: most panels need the full width (code, bytes, lanes).
  const layout = spec.layout ?? 'column';
  return (
    <div className="vz-composite" data-layout={layout} data-count={spec.panels.length}>
      {spec.panels.map((raw, i) => {
        const panel = panelWithShared(raw, spec.params) as PanelSpec;
        const own = panelStep(panel, step);
        const caption = stepCaption(panel, own, env);
        const draw = FIGURES[panel.kind] as (p: FigureProps<PanelSpec>) => ReactNode;
        return (
          <section key={i} className="vz-panel" data-kind={panel.kind} data-style={panel.style ?? spec.style}>
            {panel.title && <p className="vz-panel-title">{panel.title}</p>}
            <div className="vz-panel-figure">{draw({ spec: panel, step: own, env, setStep })}</div>
            {caption && <p className="vz-caption vz-panel-caption">{caption}</p>}
          </section>
        );
      })}
    </div>
  );
}

/**
 * S-215: a concept explorer, the large visual: a rail of the stages, the
 * stage's figure large with its own sliders and player, and beside it what to
 * see and one thing to try. The explorer's sliders (drawn by the frame, under
 * everything) reach every stage, so a value set at one stage is the value at
 * the next. Arrow keys move between stages while the rail has the focus.
 */
function ExplorerFigure({ spec, env }: { spec: ExplorerVisual; env: Env }) {
  const [at, setAt] = useState(0);
  const [seen, setSeen] = useState<Set<number>>(() => new Set([0]));
  const count = spec.stages.length;
  const go = (n: number) => {
    const next = Math.max(0, Math.min(count - 1, n));
    setAt(next);
    setSeen((before) => (before.has(next) ? before : new Set([...before, next])));
  };
  useEffect(() => {
    setAt(0);
    setSeen(new Set([0]));
  }, [spec]);
  const stage = spec.stages[at]!;
  return (
    <div className="vz-explorer">
      <ol className="vz-stages" role="tablist" aria-label="Stages" onKeyDown={(e) => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
          e.preventDefault();
          go(at + (e.key === 'ArrowRight' ? 1 : -1));
          // The focus goes with the stage, so the next arrow carries on from it.
          const rail = e.currentTarget;
          requestAnimationFrame(() => rail.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
        }}
      >
        {spec.stages.map((s, i) => (
          <li key={i}>
            <button type="button" role="tab" aria-selected={i === at} tabIndex={i === at ? 0 : -1} data-seen={seen.has(i) || undefined} onClick={() => go(i)}>
              <span className="mono vz-stage-n">{i + 1}</span>
              <span className="vz-stage-name">{s.title}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="vz-stage" role="tabpanel" aria-label={stage.title}>
        {/* Keyed by the stage, so each keeps its own steps and its own sliders start fresh. */}
        <StagePanel key={at} panel={panelWithShared(stage.panel, spec.params) as PanelSpec} shared={env} sharedIds={(spec.params ?? []).map((p) => p.id)} look={stage.panel.style ?? spec.style} />
        <div className="vz-stage-words">
          <h4>{stage.title}</h4>
          {stage.text && <p>{stage.text}</p>}
          {stage.task && <p className="vz-stage-task">{stage.task}</p>}
          <div className="vz-stage-nav">
            <button type="button" className="text-button" disabled={at === 0} onClick={() => go(at - 1)}>
              Back
            </button>
            <span className="mono">
              {at + 1} / {count}
            </span>
            <button type="button" className="text-button vz-stage-next" disabled={at === count - 1} onClick={() => go(at + 1)}>
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One stage's figure: drawn by its own kind, with its own steps and sliders; the explorer's shared values come in from above. */
function StagePanel({ panel, shared, sharedIds, look }: { panel: PanelSpec; shared: Env; sharedIds: string[]; look?: string }) {
  const steps = stepCount(panel);
  const [step, setStepState] = useState(-1);
  const [own, setOwn] = useState<Env>(() => startEnv(panel));
  const setStep = useCallback((n: number) => setStepState(Math.max(-1, Math.min(n, steps - 1))), [steps]);
  // The stage's own values, with the shared ones always as the explorer has them.
  const env = useMemo(() => ({ ...own, ...Object.fromEntries(sharedIds.map((id) => [id, shared[id] ?? own[id] ?? 0])) }), [own, shared, sharedIds]);
  const ownParams = ('params' in panel ? (panel.params ?? []) : []).filter((p) => !sharedIds.includes(p.id));
  const toggles = panel.kind === 'explorable' ? (panel.toggles ?? []) : [];
  const caption = stepCaption(panel, step, env) ?? panel.caption;
  const draw = FIGURES[panel.kind] as (p: FigureProps<PanelSpec>) => ReactNode;
  return (
    <section className="vz-stage-figure" data-kind={panel.kind} data-style={look}>
      <div className="vz-panel-figure">{draw({ spec: panel, step, env, setStep })}</div>
      <Sliders params={ownParams} toggles={toggles} env={env} onChange={setOwn} />
      {(caption || steps > 0) && (
        <div className="vz-foot">
          {caption && <p className="vz-caption">{caption}</p>}
          <Player steps={steps} step={step} onStep={setStep} label={PLAYER_LABEL[panel.kind] ?? 'Steps'} />
        </div>
      )}
    </section>
  );
}

/** The caption for the current step, when the kind has steps with captions (a matrix view's carry the numbers of the sliders' values). */
function stepCaption(spec: VisualSpec | PanelSpec, step: number, env: Env = {}): string | undefined {
  if (spec.kind === 'zoom-stack') return spec.levels[step + 1]?.caption;
  if (step < 0) return undefined;
  switch (spec.kind) {
    case 'state-machine': {
      const run = runMachine(spec);
      const symbol = spec.input?.[step];
      if (run.stuck !== null && step >= run.stuck) return `Reading "${spec.input?.[run.stuck]}": no transition from ${spec.states.find((s) => s.id === run.states[run.stuck!])?.label ?? run.states[run.stuck]}, so the machine stops.`;
      const name = (id: string | undefined) => spec.states.find((s) => s.id === id)?.label ?? id;
      return symbol === undefined ? undefined : `Read "${symbol}": ${name(run.states[step])} → ${name(run.states[step + 1])}.`;
    }
    case 'graph':
    case 'array':
      return spec.steps?.[step]?.caption;
    case 'stepper':
      return spec.frames[step]?.caption;
    case 'memory-layout':
      return spec.accesses?.[step]?.caption;
    case 'matrix-view':
      return matrixStepCaption(spec, env, step);
    default:
      return undefined;
  }
}

function startEnv(spec: VisualSpec | PanelSpec): Env {
  if (spec.kind === 'explorer') return paramEnv(spec.params);
  if (spec.kind === 'composite') {
    const env = paramEnv(compositeParams(spec));
    for (const p of spec.panels) if (p.kind === 'explorable') for (const t of p.toggles ?? []) env[t.id] = t.value ? 1 : 0;
    return env;
  }
  if (spec.kind === 'explorable') {
    const env = paramEnv(spec.params);
    for (const t of spec.toggles ?? []) env[t.id] = t.value ? 1 : 0;
    return env;
  }
  return 'params' in spec ? paramEnv(spec.params) : {};
}

const PLAYER_LABEL: Partial<Record<VisualSpec['kind'], string>> = { 'memory-layout': 'Accesses', 'state-machine': 'Input', timeline: 'Time', 'zoom-stack': 'Levels', 'concept-map': 'Level by level', 'computation-graph': 'Forward, then back', 'matrix-view': 'Steps' };

/** A drawn visual: title, figure, its sliders and player, caption, "try this" prompts, then `foot` (the verdict). */
export function VisualFrame({ spec, foot }: { spec: VisualSpec; foot?: ReactNode }) {
  const steps = stepCount(spec);
  const [step, setStepState] = useState(-1);
  const [env, setEnv] = useState<Env>(() => startEnv(spec));
  useEffect(() => {
    setStepState(-1);
    setEnv(startEnv(spec));
  }, [spec]);
  const setStep = useCallback((n: number) => setStepState(Math.max(-1, Math.min(n, steps - 1))), [steps]);
  const caption = (spec.kind === 'composite' || spec.kind === 'explorer' ? undefined : stepCaption(spec, step, env)) ?? spec.caption;
  const figure = (FIGURES[spec.kind] as (p: FigureProps<VisualSpec>) => ReactNode)({ spec, step, env, setStep });
  const params = spec.kind === 'composite' ? compositeParams(spec) : 'params' in spec ? (spec.params ?? []) : [];
  // S-215: the explorer's shared sliders stand above its stages, where every stage can see them.
  const above = spec.kind === 'explorer';
  const toggles = spec.kind === 'explorable' ? (spec.toggles ?? []) : spec.kind === 'composite' ? spec.panels.flatMap((p) => (p.kind === 'explorable' ? (p.toggles ?? []) : [])) : [];
  return (
    <figure className="vz" data-kind={spec.kind} data-style={spec.kind === 'composite' ? undefined : spec.style}>

      {spec.title && <figcaption className="vz-title">{spec.title}</figcaption>}
      {above && <Sliders params={params} toggles={toggles} env={env} onChange={setEnv} />}
      <div className="vz-figure">{figure}</div>
      {!above && <Sliders params={params} toggles={toggles} env={env} onChange={setEnv} />}
      {(caption || steps > 0) && (
        <div className="vz-foot">
          {caption && <p className="vz-caption">{caption}</p>}
          <Player steps={steps} step={step} onStep={setStep} label={PLAYER_LABEL[spec.kind] ?? 'Steps'} compact={spec.kind === 'concept-map'} start={spec.kind === 'concept-map' ? 'Walk it from the root' : undefined} />
        </div>
      )}
      {spec.try && spec.try.length > 0 && (
        <ul className="vz-try" aria-label="Try this">
          {spec.try.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      {foot}
    </figure>
  );
}

/**
 * A ```visual block from the tutor: validated, then drawn, or a quiet note
 * saying why not. Memoised on its source: while a reply streams, the text
 * around a finished visual grows on every word and the figure must not redraw.
 */
export const VisualBlock = memo(VisualBlockInner, (a, b) => a.source === b.source && Boolean(a.foot) === Boolean(b.foot));

function VisualBlockInner({ source, foot }: { source: string; foot?: (spec: VisualSpec) => ReactNode }) {
  // S-292: what cannot be drawn as written is drawn from its valid parts; the learner never sees an error or the raw spec.
  const parsed = useMemo(() => {
    const p = parseVisual(source);
    if (p.ok) return p.spec;
    return salvageVisual(source)?.spec ?? null;
  }, [source]);
  if (parsed) return <VisualFrame spec={parsed} foot={foot?.(parsed)} />;
  return (
    <figure className="vz vz-broken">
      <p className="vz-caption">This picture could not be drawn.</p>
    </figure>
  );
}
