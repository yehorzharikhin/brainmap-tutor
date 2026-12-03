import { distModel, iconCounts, seededRandom, tailProbability, compileValue, type DistModel, type DistributionLabVisual, type Env } from '@brain/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { num } from './ComputationGraphFigure';

const W = 640;
const H = 230;
const PAD = { l: 14, r: 12, t: 14, b: 26 };

/** A chance as a percentage and as people in 1,000 (risk communication: both forms). */
function chance(p: number): string {
  if (p < 0.001) return 'under 0.1% (fewer than 1 in 1,000)';
  return `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}% (about ${Math.round(p * 1000)} in 1,000)`;
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

const normalPdf = (mu: number, sd: number) => (x: number) => Math.exp(-((x - mu) ** 2) / (2 * sd * sd)) / (sd * Math.sqrt(2 * Math.PI));

/**
 * 8C (S-298): probability you can sample (Seeing Theory, R Psychologist,
 * icon arrays): a histogram that builds up against the true density (+1 drops
 * a single draw in; +10 and +100 come in batches); the central limit theorem,
 * each draw the mean of n; a tail area shaded, its chance written as a
 * percentage and as people in 1,000; a test and a base rate as a grid of
 * people, stepped from everyone to "of those who test positive, who has it".
 * Samples are seeded, so a figure shows the same draws every time.
 */
export function DistributionLabFigure({ spec, env }: { spec: DistributionLabVisual; env: Env }) {
  if (spec.mode === 'icons') return <IconArray spec={spec} env={env} />;
  return <Histogram spec={spec} env={env} />;
}

function Histogram({ spec, env }: { spec: DistributionLabVisual; env: Env }) {
  const model = useMemo(() => distModel(spec.dist!, env, spec.params), [spec, env]);
  const alt = useMemo(() => (spec.alt ? distModel(spec.alt, env, spec.params) : null), [spec, env]);
  const n = spec.mode === 'clt' ? Math.max(1, Math.round(compileValue(spec.n ?? 1, (spec.params ?? []).map((p) => p.id))(env))) : 1;
  const rng = useRef(seededRandom(spec.seed ?? 7));
  const [samples, setSamples] = useState<number[]>([]);
  const [falling, setFalling] = useState<number | null>(null);
  // A changed distribution or n starts the samples afresh.
  useEffect(() => {
    rng.current = seededRandom(spec.seed ?? 7);
    setSamples([]);
    setFalling(null);
  }, [spec, model, n]);
  const draw = () => {
    if (n === 1) return model.sample(rng.current);
    let s = 0;
    for (let i = 0; i < n; i++) s += model.sample(rng.current);
    return s / n;
  };
  const add = (k: number) => {
    const next = Array.from({ length: k }, draw);
    setSamples((before) => [...before, ...next].slice(-20000));
    setFalling(k === 1 ? next[0]! : null);
  };

  const [lo, hi] = model.range;
  const discrete = model.discrete && n === 1;
  const x = (v: number) => PAD.l + ((v - lo) / (hi - lo || 1)) * (W - PAD.l - PAD.r);
  // Bins: one per whole number for a discrete distribution; else `bins`, fewer while there are few samples (√N).
  // Bins: one per whole number for a discrete distribution; else `bins`, fewer while there are few samples (√N),
  // and for the means of n fine enough that their narrow bell shows (2.5 bins per spread). Counted here, once per change.
  const bins = useMemo(() => {
    const out = discrete
      ? Array.from({ length: Math.round(hi - lo) + 1 }, (_, i) => ({ from: lo + i - 0.5, to: lo + i + 0.5, count: 0 }))
      : (() => {
          const want = spec.bins ?? (spec.mode === 'clt' && n > 1 ? Math.min(96, Math.max(24, Math.round((hi - lo) / (model.sd / Math.sqrt(n) / 2.5)))) : 24);
          const k = samples.length < 100 ? Math.max(8, Math.min(want, Math.round(Math.sqrt(Math.max(samples.length, 64))))) : want;
          return Array.from({ length: k }, (_, i) => ({ from: lo + ((hi - lo) * i) / k, to: lo + ((hi - lo) * (i + 1)) / k, count: 0 }));
        })();
    for (const v of samples) {
      const b = out.find((bin) => v >= bin.from && v < bin.to) ?? (v >= hi && !discrete ? out.at(-1) : undefined);
      if (b) b.count++;
    }
    return out;
  }, [discrete, lo, hi, spec.bins, spec.mode, n, model.sd, samples]);
  // Bars are scaled as if at least 30 draws were in, so a few draws rise towards the curve instead of towering over it.
  const N = Math.max(samples.length, 30);
  const height = (b: { from: number; to: number; count: number }) => (discrete ? b.count / N : b.count / (N * (b.to - b.from)));
  const theory: (v: number) => number = spec.mode === 'clt' && n > 1 ? normalPdf(model.mean, model.sd / Math.sqrt(n)) : model.pdf;
  const grid = Array.from({ length: 201 }, (_, i) => lo + ((hi - lo) * i) / 200);
  // The height is set by the curves alone, so it does not jump as draws come in.
  const peak = Math.max(...(discrete ? Array.from({ length: Math.round(hi - lo) + 1 }, (_, i) => theory(lo + i)) : grid.map(theory)), alt ? Math.max(...grid.map(alt.pdf)) : 0, 1e-9);
  const y = (v: number) => H - PAD.b - Math.min(1.08, v / (peak * 1.25)) * (H - PAD.t - PAD.b);
  const curve = (f: (v: number) => number) => grid.map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(f(v)).toFixed(1)}`).join('');

  const at = spec.tail ? compileValue(spec.tail.at, (spec.params ?? []).map((p) => p.id))(env) : null;
  const p = spec.tail && at !== null ? tailProbability(spec.mode === 'clt' && n > 1 ? ({ ...model, pdf: theory } as DistModel) : model, spec.tail.side, at) : null;
  const inTail = (v: number) => (spec.tail && at !== null ? (spec.tail.side === 'right' ? v >= at : spec.tail.side === 'left' ? v <= at : Math.abs(v - model.mean) >= Math.abs(at - model.mean)) : false);
  const tailPath = (() => {
    if (!spec.tail || at === null || discrete) return '';
    const region = (a: number, b: number) => {
      const pts = grid.filter((v) => v >= a && v <= b);
      if (!pts.length) return '';
      return `M${x(pts[0]!)},${y(0)} ${pts.map((v) => `L${x(v).toFixed(1)},${y(theory(v)).toFixed(1)}`).join(' ')} L${x(pts.at(-1)!)},${y(0)}Z`;
    };
    const d = Math.abs(at - model.mean);
    if (spec.tail.side === 'right') return region(at, hi);
    if (spec.tail.side === 'left') return region(lo, at);
    return region(lo, model.mean - d) + region(model.mean + d, hi);
  })();
  const ticks = (() => {
    const span = hi - lo;
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find((s) => span / s <= 7) ?? span / 6;
    const out: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(6)));
    return out;
  })();

  return (
    <div className="vz-dl">
      <svg className="vz-svg vz-dl-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${spec.dist!.label ?? spec.dist!.type} distribution, ${samples.length} samples drawn`}>
        <line className="vz-dl-base" x1={PAD.l} y1={y(0)} x2={W - PAD.r} y2={y(0)} />
        {ticks.map((t) => (
          <g key={t} className="vz-dl-tick">
            <line x1={x(t)} y1={y(0)} x2={x(t)} y2={y(0) + 4} />
            <text x={x(t)} y={H - 8}>
              {num(t)}
            </text>
          </g>
        ))}
        {tailPath && <path className="vz-dl-tail" d={tailPath} />}
        {bins.map((b, i) => {
          const h = height(b);
          if (!h) return null;
          const x1 = discrete ? x(b.from + 0.5) - Math.min(18, ((W - PAD.l - PAD.r) / (hi - lo + 1)) * 0.35) : x(b.from) + 0.5;
          const x2 = discrete ? x(b.from + 0.5) + Math.min(18, ((W - PAD.l - PAD.r) / (hi - lo + 1)) * 0.35) : x(b.to) - 0.5;
          return <rect key={i} className="vz-dl-bar" data-tail={inTail((b.from + b.to) / 2) || undefined} x={x1} y={y(h)} width={Math.max(1, x2 - x1)} height={y(0) - y(h)} />;
        })}
        {discrete ? (
          Array.from({ length: Math.round(hi - lo) + 1 }, (_, i) => lo + i).map((k) => <circle key={k} className="vz-dl-pmf" cx={x(k)} cy={y(theory(k))} r={3} />)
        ) : (
          <path className="vz-dl-curve" d={curve(theory)} />
        )}
        {alt && !discrete && <path className="vz-dl-alt" d={curve(alt.pdf)} />}
        {/* The central limit theorem: the skewed parent stays in view, faint, behind its bell of means. */}
        {spec.mode === 'clt' && n > 1 && !model.discrete && <path className="vz-dl-parent" d={curve(model.pdf)} />}
        {at !== null && <line className="vz-dl-at" x1={x(at)} y1={PAD.t} x2={x(at)} y2={y(0)} />}
        {at !== null && spec.tail!.side === 'two' && <line className="vz-dl-at vz-dl-mirror" x1={x(2 * model.mean - at)} y1={PAD.t} x2={x(2 * model.mean - at)} y2={y(0)} />}
        {/* The chance stands at its marker (R Psychologist): the number where the area is. */}
        {at !== null && p !== null && (
          <g className="vz-dl-p" transform={`translate(${Math.min(W - 70, x(at) + 8)},${PAD.t + 12})`}>
            <text className="vz-dl-p-big">{p < 0.001 ? '<0.1%' : `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`}</text>
            <text className="vz-dl-p-small" y={15}>
              {p < 0.001 ? '<1 in 1,000' : `${Math.round(p * 1000)} in 1,000`}
            </text>
          </g>
        )}
        {/* The central limit theorem's two curves, named where they are. */}
        {spec.mode === 'clt' && n > 1 && !discrete && (
          <>
            <text className="vz-dl-name vz-dl-name-strong" x={Math.min(W - 80, x(model.mean + (model.sd / Math.sqrt(n)) * 1.2) + 6)} y={y(theory(model.mean + (model.sd / Math.sqrt(n)) * 1.2)) - 4}>
              mean of {n}
            </text>
            <text className="vz-dl-name" x={Math.min(W - 110, x(model.mean + model.sd * 1.6) + 6)} y={y(model.pdf(model.mean + model.sd * 1.6)) - 6}>
              one {spec.dist!.label ?? 'draw'}
            </text>
          </>
        )}
        {falling !== null && <circle key={samples.length} className="vz-dl-drop" cx={x(falling)} cy={y(0) - 4} r={4} />}
      </svg>
      <div className="vz-dl-controls">
        <span className="vz-dl-buttons" role="group" aria-label="Draw samples">
          {[1, 10, 100].map((k) => (
            <button key={k} type="button" className="text-button vz-dl-draw" onClick={() => add(k)}>
              +{k}
            </button>
          ))}
          <button type="button" className="text-button" disabled={!samples.length} onClick={() => (setSamples([]), setFalling(null))}>
            Clear
          </button>
        </span>
        <span className="mono vz-dl-count">
          {samples.length} {spec.mode === 'clt' && n > 1 ? `means of ${n}` : samples.length === 1 ? 'draw' : 'draws'}
        </span>
      </div>
      <p className="vz-dl-read">
        {spec.mode === 'clt' && n > 1 ? (
          <span className="mono">
            centre {num(model.mean)} · spread {num(model.sd)}/√{n} = {num(model.sd / Math.sqrt(n))}
          </span>
        ) : (
          <>
            {cap(spec.dist!.label ?? spec.dist!.type)}: mean {num(model.mean)}, spread {num(model.sd)}
            {alt ? `; ${spec.alt!.label ?? 'the other'} (dashed): mean ${num(alt.mean)}` : ''}.
          </>
        )}
        {p !== null && (
          <>
            {' '}
            {cap(spec.tail!.label ?? 'the shaded tail')}: <b>{chance(p)}</b>
            {samples.length > 0 && `; ${samples.filter(inTail).length} of ${samples.length} draws landed there`}.
          </>
        )}
      </p>
    </div>
  );
}

function IconArray({ spec, env }: { spec: DistributionLabVisual; env: Env }) {
  const c = iconCounts(spec.icons!, env, spec.params);
  const [has, pos] = spec.icons!.labels ?? ['has it', 'tests positive'];
  const [stage, setStage] = useState(0);
  useEffect(() => setStage(0), [spec]);
  const cols = c.total === 100 ? 10 : 40;
  const cell = c.total === 100 ? 26 : 15;
  const rows = Math.ceil(c.total / cols);
  // Grouped, not scattered: those who have it and test positive, have it and do not, test positive without it, the rest.
  const kinds = [...Array(c.truePos).fill('tp'), ...Array(c.has - c.truePos).fill('fn'), ...Array(c.falsePos).fill('fp'), ...Array(c.total - c.has - c.falsePos).fill('tn')] as ('tp' | 'fn' | 'fp' | 'tn')[];
  // Each step carries its own key and the spec's own words; the readout is keys and numbers (design review 8C).
  const steps: { key: 'tn' | 'fn' | 'fp' | 'tp'; label: string }[] = [
    { key: 'tn', label: 'Everyone' },
    { key: 'fn', label: cap(has) },
    { key: 'fp', label: cap(pos) },
    { key: 'tp', label: 'Both' },
  ];
  const k = (kind: 'tn' | 'fn' | 'fp' | 'tp') => <i className="vz-dl-key" data-kind={kind} aria-hidden="true" />;
  const pct = c.positives ? ((100 * c.truePos) / c.positives).toFixed(1) : '0';
  const read = [
    <>{c.total.toLocaleString('en')} people</>,
    <>
      {k('fn')} {c.has} of {c.total.toLocaleString('en')}
    </>,
    <>
      {k('fp')} {c.positives} = {k('tp')} {c.truePos} + {k('fp')} {c.falsePos}
    </>,
    <>
      {k('tp')} {c.truePos} of {k('fp')} {c.positives} = <b className="vz-dl-big">{pct}%</b>
    </>,
  ][stage];
  const said = [`${c.total} people`, `${c.has} of ${c.total} ${has}`, `${c.positives} ${pos}: ${c.truePos} of them ${has}, ${c.falsePos} not`, `${c.truePos} of the ${c.positives} who ${pos} ${has}: ${pct}%`][stage];
  return (
    <div className="vz-dl vz-dl-icons" data-stage={stage}>
      <svg className="vz-svg vz-dl-people" viewBox={`0 0 ${cols * cell} ${rows * cell}`} role="img" aria-label={said}>
        {kinds.map((kind, i) => {
          const r = rows - 1 - Math.floor(i / cols);
          const col = i % cols;
          return <circle key={i} className="vz-dl-person" data-kind={kind} cx={col * cell + cell / 2} cy={r * cell + cell / 2} r={cell * 0.34} />;
        })}
      </svg>
      <div className="vz-dl-controls">
        <span className="vz-dl-buttons" role="group" aria-label="Look at">
          {steps.map((st, i) => (
            <button key={st.label} type="button" className="vz-dl-add" aria-pressed={stage === i} onClick={() => setStage(i)}>
              {k(st.key)} {st.label}
            </button>
          ))}
        </span>
      </div>
      <p className="vz-dl-read mono" aria-live="polite">
        {read}
      </p>
    </div>
  );
}
