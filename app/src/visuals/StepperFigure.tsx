import { stepperAt, type StepperVisual } from '@brain/core';
import { ArrayStrip } from './ArrayFigure';

const show = (v: unknown) => (v === null ? 'null' : typeof v === 'string' ? v : String(v));

/** An algorithm run line by line: the code with the current line, the variables, and an array or table. */
export function StepperFigure({ spec, step }: { spec: StepperVisual; step: number }) {
  const s = stepperAt(spec, step);
  const vars = Object.entries(s.vars);
  const written = new Set(s.written.map(([r, c]) => `${r}:${c}`));
  const marked = new Set(s.mark.map(([r, c]) => `${r}:${c}`));
  const cols = Math.max(0, ...(s.cells ?? []).map((r) => r.length), spec.table?.cols?.length ?? 0);
  return (
    <div className="vz-stepper" data-code={spec.code ? true : undefined}>
      {spec.code && (
        <ol className="vz-code mono" aria-label={spec.code.lang ? `${spec.code.lang} code` : 'Code'}>
          {spec.code.lines.map((line, i) => (
            <li key={i} data-on={s.line === i + 1 || undefined}>
              <span className="vz-code-n">{i + 1}</span>
              <span className="vz-code-text">{line || ' '}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="vz-state">
        {vars.length > 0 ? (
          <dl className="vz-vars mono">
            {vars.map(([k, v]) => (
              <div key={k} data-changed={s.changed.includes(k) || undefined}>
                <dt>{k}</dt>
                <dd>{show(v)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          spec.code && <p className="vz-hint mono">No variables yet.</p>
        )}
        {s.out.length > 0 && (
          <pre className="vz-out mono" aria-label="Output">
            {s.out.join('\n')}
          </pre>
        )}
      </div>
      <div className="vz-panels">
        {s.items && <ArrayStrip items={s.items} highlight={s.highlight} done={s.done} pointers={s.pointers} />}
        {s.cells && (
          <table className="vz-table mono">
            {spec.table?.cols && (
              <thead>
                <tr>
                  {spec.table.rows && <th />}
                  {Array.from({ length: cols }, (_, c) => (
                    <th key={c} scope="col">
                      {spec.table?.cols?.[c] ?? ''}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {s.cells.map((row, r) => (
                <tr key={r}>
                  {spec.table?.rows && <th scope="row">{spec.table.rows[r] ?? ''}</th>}
                  {Array.from({ length: cols }, (_, c) => {
                    const v = row[c];
                    return (
                      <td key={c} data-written={written.has(`${r}:${c}`) || undefined} data-marked={marked.has(`${r}:${c}`) || undefined}>
                        {v === null || v === undefined ? '' : String(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
