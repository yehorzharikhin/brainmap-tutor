import { OP_RULE, OP_SYMBOL, runGraph, type ComputationGraphVisual, type Env } from '@brain/core';
import { useMemo } from 'react';

const W = 640;
const NODE_W = 84;
const NODE_H = 30;
const ROW = 74;
const PAD_Y = 30;

/** Three significant figures, a real minus sign, "—" for what is not a number. */
export function num(x: number | undefined): string {
  if (x === undefined || !Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  const s = a >= 1e4 || a < 1e-3 ? x.toExponential(2) : Number(x.toPrecision(3)).toString();
  return s.replace('-', '−');
}

/**
 * 8C (S-298): a calculation as a circuit (CS231n, Olah, micrograd): left to
 * right in columns by the longest path from an input, rows ordered to cut
 * crossings. Each node shows its value above (ink) and, once the backward pass
 * reaches it, its gradient below (the accent, after a ∂). The player runs the
 * forward pass one operation at a time, then the backward pass in reverse; the
 * line under the circuit says what the current gate does, with its numbers.
 */
export function ComputationGraphFigure({ spec, step, env }: { spec: ComputationGraphVisual; step: number; env: Env }) {
  const run = useMemo(() => runGraph(spec, env), [spec, env]);
  const byId = useMemo(() => new Map(spec.nodes.map((n) => [n.id, n])), [spec]);

  // Layout: columns by longest path; rows by the mean row of a node's inputs (two sweeps).
  const layout = useMemo(() => {
    const cols = Math.max(...run.column.values()) + 1;
    const byCol: string[][] = Array.from({ length: cols }, () => []);
    for (const id of run.order) byCol[run.column.get(id)!]!.push(id);
    const row = new Map<string, number>();
    byCol.forEach((ids) => ids.forEach((id, i) => row.set(id, i)));
    for (let sweep = 0; sweep < 2; sweep++) {
      for (const ids of byCol.slice(1)) {
        const mean = (id: string) => {
          const of = byId.get(id)!.of ?? [];
          return of.length ? of.reduce((n, o) => n + row.get(o)!, 0) / of.length : row.get(id)!;
        };
        ids.sort((a, b) => mean(a) - mean(b)).forEach((id, i) => row.set(id, i));
      }
    }
    const rows = Math.max(...byCol.map((c) => c.length));
    const gap = cols > 1 ? (W - NODE_W - 20) / (cols - 1) : 0;
    const pos = new Map<string, { x: number; y: number }>();
    byCol.forEach((ids, c) => {
      const offset = (rows - ids.length) / 2;
      ids.forEach((id) => pos.set(id, { x: 10 + c * gap, y: PAD_Y + (row.get(id)! + offset) * ROW }));
    });
    return { pos, height: PAD_Y * 2 + (rows - 1) * ROW + NODE_H };
  }, [run, byId]);

  // Where the walk is: forward steps 0..F-1, then backward steps F..2F-1 (in reverse order of the operations).
  const F = run.ops.length;
  const forwardDone = new Set(step < 0 ? [] : run.ops.slice(0, Math.min(F, step + 1)));
  const backwardDone = new Set(step < F ? [] : [...run.ops].reverse().slice(0, step - F + 1));
  const current = step < 0 ? null : step < F ? run.ops[step]! : [...run.ops].reverse()[step - F]!;
  const backward = step >= F;
  // Before the walk everything is shown; during it, values appear as the forward pass reaches them.
  const shown = (id: string) => step < 0 || forwardDone.has(id) || !run.ops.includes(id);
  // A gradient is known for the output from the first backward step, and for a node once a gate it feeds has passed it back.
  const gradKnown = (id: string) => {
    if (step < 0) return true;
    if (!backward) return false;
    if (id === spec.output) return true;
    return spec.nodes.some((n) => (n.of ?? []).includes(id) && backwardDone.has(n.id));
  };

  // A node's name: its own label, else its slider's label, else its id.
  const name = (id: string) => {
    const n = byId.get(id)!;
    return n.label ?? (n.param ? spec.params?.find((p) => p.id === n.param)?.label : undefined) ?? id;
  };
  const caption = (() => {
    if (!current) return `Step through: forward to the output, then back. The output ${name(spec.output)} = ${num(run.value.get(spec.output))}.`;
    const n = byId.get(current)!;
    const ins = (n.of ?? []).map((o) => `${name(o)} = ${num(run.value.get(o))}`);
    if (!backward) return `${name(current)} = ${OP_SYMBOL[n.op] ?? n.op}(${(n.of ?? []).map(name).join(', ')}) = ${num(run.value.get(current))}${ins.length ? `   (${ins.join(', ')})` : ''}`;
    const g = run.grad.get(current)!;
    const parts = (n.of ?? []).map((o, i) => `${name(o)} gets ${num(run.local.get(current)?.[i])} × ${num(g)} = ${num((run.local.get(current)?.[i] ?? 0) * g)}`);
    const rule = OP_RULE[n.op] ?? '';
    return `${rule.charAt(0).toUpperCase()}${rule.slice(1)}: ${parts.join('; ')}.`;
  })();
  // The gradients this backward step has just written (the gate's inputs, and the output on the first step): in the accent; the settled ones quieter.
  const fresh = new Set<string>(backward && current ? [...(byId.get(current)!.of ?? []), ...(step === F ? [spec.output] : [])] : []);
  const note = current ? spec.notes?.[current] : undefined;

  const edge = (from: string, to: string) => {
    const a = layout.pos.get(from)!;
    const b = layout.pos.get(to)!;
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    const mid = (x1 + x2) / 2;
    return `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`;
  };

  return (
    <div className="vz-cg">
      <svg className="vz-svg vz-cg-svg" viewBox={`0 0 ${W} ${layout.height}`} role="img" aria-label={`Computation graph with output ${name(spec.output)}`}>
        {(spec.groups ?? []).map((g, i) => {
          const ps = g.of.map((id) => layout.pos.get(id)!).filter(Boolean);
          const x = Math.min(...ps.map((p) => p.x)) - 8;
          const y = Math.min(...ps.map((p) => p.y)) - 22;
          const x2 = Math.max(...ps.map((p) => p.x)) + NODE_W + 8;
          const y2 = Math.max(...ps.map((p) => p.y)) + NODE_H + 22;
          return (
            <g key={i} className="vz-cg-group">
              <rect x={x} y={y} width={x2 - x} height={y2 - y} rx={3} />
              <text x={x + 2} y={y - 5}>
                {g.label}
              </text>
            </g>
          );
        })}
        {spec.nodes.flatMap((n) =>
          (n.of ?? []).map((o) => {
            const active = current === n.id;
            const d = edge(o, n.id);
            const i = (n.of ?? []).indexOf(o);
            const a = layout.pos.get(o)!;
            return (
              <g key={`${o}-${n.id}`} className="vz-cg-edge" data-active={active || undefined} data-back={(active && backward) || undefined}>
                <path d={d} />
                {/* Going back, each active wire carries its local factor: the chain rule where it happens (Olah). */}
                {active && backward && (
                  <text className="vz-cg-factor" x={a.x + NODE_W + 8} y={a.y + NODE_H / 2 - 6}>
                    × {num(run.local.get(n.id)?.[i])}
                  </text>
                )}
                {active && (
                  <circle key={`${step}`} r={3.5} className="vz-cg-dot">
                    <animateMotion dur="0.45s" fill="freeze" path={d} keyPoints={backward ? '1;0' : '0;1'} keyTimes="0;1" calcMode="linear" />
                  </circle>
                )}
              </g>
            );
          }),
        )}
        {spec.nodes.map((n) => {
          const p = layout.pos.get(n.id)!;
          const leaf = n.op === 'input' || n.op === 'const';
          return (
            <g key={n.id} className="vz-cg-node" data-op={n.op} data-current={current === n.id || undefined} data-output={n.id === spec.output || undefined} transform={`translate(${p.x},${p.y})`}>
              <title>{name(n.id)}</title>
              <text className="vz-cg-value" x={NODE_W / 2} y={-6}>
                {shown(n.id) ? num(run.value.get(n.id)) : ''}
              </text>
              <rect width={NODE_W} height={NODE_H} rx={3} />
              {!leaf && (
                <g className="vz-cg-op">
                  {(() => {
                    // A small pill sized to the operation's name, half over the node's left edge.
                    const w = Math.max(18, (OP_SYMBOL[n.op] ?? '').length * 6.2 + 8);
                    return <rect x={-w / 2} y={NODE_H / 2 - 9} width={w} height={18} rx={9} />;
                  })()}
                  <text x={0} y={NODE_H / 2 + 3.5}>
                    {OP_SYMBOL[n.op]}
                  </text>
                </g>
              )}
              <text className="vz-cg-label" x={NODE_W / 2 + (leaf ? 0 : Math.max(9, (OP_SYMBOL[n.op] ?? '').length * 3.1 + 4) / 2 + 2)} y={NODE_H / 2 + 4}>
                {name(n.id).length > 11 ? `${name(n.id).slice(0, 10)}…` : name(n.id)}
              </text>
              <text className="vz-cg-grad" data-fresh={fresh.has(n.id) || undefined} x={NODE_W / 2} y={NODE_H + 14}>
                {gradKnown(n.id) ? `∂ ${num(run.grad.get(n.id))}` : ''}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="vz-cg-rule" aria-live="polite">
        {caption}
        {note && <span className="vz-cg-note"> {note}</span>}
      </p>
    </div>
  );
}
