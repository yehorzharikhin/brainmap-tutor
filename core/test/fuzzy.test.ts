import { describe, expect, it } from 'vitest';
import { fuzzyFind, fuzzyScore, slips } from '../src/fuzzy';

const TOPICS = ['Topology of metric spaces', 'Point-set topology', 'Linear algebra', 'Gradient descent and convergence rates', 'Probability spaces', 'Threads, mutexes and condition variables', 'Typology of errors'];
const find = (q: string) => fuzzyFind(q, TOPICS, (t) => t, 3);

describe('search that forgives typos (S-137)', () => {
  it('counts a swap of two neighbours as one slip', () => {
    expect(slips('toplogy', 'topology', 2)).toBe(1);
    expect(slips('tpoology', 'topology', 2)).toBe(1);
    expect(slips('abc', 'xyz', 1)).toBe(2);
  });

  it('finds a misspelled topic', () => {
    expect(find('toplogy')[0]).toMatch(/topology/i);
    expect(find('tpoology')[0]).toMatch(/topology/i);
    expect(find('lienar algebra')[0]).toBe('Linear algebra');
    expect(find('gradiant decent')[0]).toBe('Gradient descent and convergence rates');
    expect(find('mutex')[0]).toBe('Threads, mutexes and condition variables');
  });

  it('ranks exact and prefix matches above slips, and words in any order', () => {
    expect(fuzzyScore('topology', 'Point-set topology')).toBeGreaterThan(fuzzyScore('topology', 'Typology of errors'));
    expect(fuzzyScore('linear', 'Linear algebra')).toBeGreaterThan(fuzzyScore('linear', 'Nonlinear systems'));
    expect(find('algebra linear')[0]).toBe('Linear algebra');
  });

  it('finds letters typed in order, and nothing for nonsense', () => {
    expect(find('linalg')[0]).toBe('Linear algebra');
    expect(find('zzqx')).toEqual([]);
    // Short words are not guessed at.
    expect(fuzzyScore('xyz', 'Linear algebra')).toBe(0);
  });

  it('a word from the cluster name counts, for less', () => {
    expect(fuzzyScore('optimization', 'Convex sets', ['Optimization'])).toBeGreaterThan(0);
    expect(fuzzyScore('optimization', 'Convex sets', ['Optimization'])).toBeLessThan(fuzzyScore('convex', 'Convex sets'));
  });
});
