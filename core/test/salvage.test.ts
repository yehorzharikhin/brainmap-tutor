import { describe, expect, it } from 'vitest';
import { parseVisual, salvageVisual, VISUAL_SAMPLES } from '../src';

const plot = { kind: 'plot-lab', x: { min: -3, max: 3 }, series: [{ label: 'f', fn: 'a*x^2' }] };

describe('salvageVisual (S-292)', () => {
  it('puts a stage panel written on the stage back where it belongs', () => {
    const spec = { kind: 'explorer', title: 'T', params: [{ id: 'a', label: 'a', min: 0, max: 2, value: 1 }], stages: [1, 2, 3].map((i) => ({ title: `S${i}`, text: 'x', ...plot })) };
    expect(parseVisual(JSON.stringify(spec)).ok).toBe(false);
    const out = salvageVisual(JSON.stringify(spec));
    expect(out?.spec.kind).toBe('explorer');
    expect(parseVisual(JSON.stringify(out!.spec)).ok).toBe(true);
  });

  it('keeps the valid stages, or falls back to a composite or a single panel', () => {
    const bad = { title: 'bad', text: 'x', panel: { kind: 'plot-lab' } };
    const good = (i: number) => ({ title: `S${i}`, text: 'x', panel: { ...plot, series: [{ label: 'f', fn: 'x^2' }] } });
    const two = salvageVisual(JSON.stringify({ kind: 'explorer', stages: [good(1), bad, good(2)] }));
    expect(two?.spec.kind).toBe('composite');
    const one = salvageVisual(JSON.stringify({ kind: 'explorer', stages: [bad, good(1), bad] }));
    expect(one?.spec.kind).toBe('plot-lab');
    expect(salvageVisual(JSON.stringify({ kind: 'explorer', stages: [bad, bad, bad] }))).toBeNull();
    expect(salvageVisual('not json')).toBeNull();
  });

  it('a composite keeps its valid panels', () => {
    const out = salvageVisual(JSON.stringify({ kind: 'composite', panels: [VISUAL_SAMPLES.array, { kind: 'graph' }, VISUAL_SAMPLES['plot-lab']] }));
    expect(out?.spec.kind).toBe('composite');
    expect(out?.dropped).toBe(1);
  });
});

describe('specs mended or read as models write them (S-292)', () => {
  it('formulas take comparisons and && ||; labels over their length are cut; lanes may be names', () => {
    const explorable = { kind: 'explorable', title: 'Test', params: [{ id: 'z', label: 'z', min: -3, max: 3, value: 2 }], readouts: [{ label: 'Reject the null hypothesis at five percent? (1 = yes, 0 = no)', expr: 'if(abs(z)>1.96 && z!=0,1,0)' }], chart: { x: { label: 'standard deviations from the mean of the null', min: -4, max: 4 }, series: [{ label: 'tail', fn: 'if(abs(x)>=z, exp(-x^2/2)/sqrt(2*pi), 0)' }] } };
    const parsed = parseVisual(JSON.stringify(explorable));
    expect(parsed.ok).toBe(true);
    const timeline = parseVisual(JSON.stringify({ kind: 'timeline', lanes: ['IF', 'EX'], spans: [{ lane: 'IF', start: 0, end: 1, label: 'fetch' }] }));
    expect(timeline.ok).toBe(true);
    expect(parseVisual(JSON.stringify({ kind: 'explorable', readouts: [{ label: 'x', expr: 'log10(100)' }] })).ok).toBe(true);
  });
});
