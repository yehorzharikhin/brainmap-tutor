import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// ADR 0026. The owner's four defaults are frozen (Phase 7): Warm dark, Warm light, Black and White
// render with exactly these colours. Changing one needs the owner's OK; this table was taken from
// tokens.css as it was when the earth palette was added.

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

const COLOURS = ['bg', 'surface', 'surface-2', 'ink', 'contour', 'pencil', 'accent', 'accent-edge', 'accent-ink', 'missing', 'ready'] as const;
const TOKENS = [...COLOURS, 'mark-halo', 'mark-pulse'] as const;

const WARM_DARK = {
  bg: '#14181d',
  surface: '#1a1f25',
  'surface-2': '#222830',
  ink: '#f0e8d6',
  contour: '#e2cfa0',
  pencil: '#868b90',
  accent: '#f47b36',
  'accent-edge': '#a8480f',
  'accent-ink': '#1a0d03',
  missing: '#f0655a',
  ready: '#7fb48a',
  'mark-halo': '52%',
  'mark-pulse': '100%',
};
const WARM_LIGHT = {
  bg: '#f5f2ea',
  surface: '#fbf9f4',
  'surface-2': '#ece8dd',
  ink: '#18181b',
  contour: '#5a4a3a',
  pencil: '#a19a8d',
  accent: '#dc5d0e',
  'accent-edge': '#9c3f05',
  'accent-ink': '#fff8f2',
  missing: '#c5352b',
  ready: '#4f8f5f',
  'mark-halo': '30%',
  'mark-pulse': '85%',
};
const FROZEN: Record<string, { mode: 'dark' | 'light'; palette: string; tokens: Record<string, string> }> = {
  'Warm dark': { mode: 'dark', palette: 'chart', tokens: WARM_DARK },
  'Warm light': { mode: 'light', palette: 'chart', tokens: WARM_LIGHT },
  Black: {
    mode: 'dark',
    palette: 'graphite',
    tokens: { ...WARM_DARK, bg: '#0a0b0e', surface: '#111216', 'surface-2': '#191a1f', ink: '#eceae4', contour: '#d9d4c7', pencil: '#7b7d82' },
  },
  White: {
    mode: 'light',
    palette: 'graphite',
    tokens: { ...WARM_LIGHT, bg: '#f4f4f1', surface: '#fbfbf9', 'surface-2': '#e9e9e5', ink: '#141416', contour: '#3a3a3c', pencil: '#a3a3a0' },
  },
};

interface Rule {
  selectors: string[];
  decls: Map<string, string>;
}

/** The top-level rules of the file (it has no at-rules), each with its own custom properties. */
function rules(text: string): Rule[] {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    selectors: sel.split(',').map((s) => s.trim()),
    decls: new Map([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()])),
  }));
}

/**
 * The specificity of a selector that matches <html> itself with these attributes, or null if it does
 * not (selectors of descendants, other attribute values).
 */
function matches(selector: string, attrs: Record<string, string>): number | null {
  const parts = selector.match(/:root|\[[\w-]+(?:='[^']*')?\]/g) ?? [];
  if (parts.join('') !== selector.replace(/\s+/g, '')) return null;
  for (const part of parts) {
    if (part === ':root') continue;
    const [, name, value] = part.match(/^\[data-([\w-]+)(?:='([^']*)')?\]$/) ?? [];
    if (!name || !(name in attrs) || (value !== undefined && attrs[name] !== value)) return null;
  }
  return parts.length;
}

/** The value each token takes on <html data-theme=mode data-palette=palette>: the cascade, by specificity then order. */
function resolve(mode: string, palette: string): Record<string, string> {
  const attrs: Record<string, string> = { theme: mode, ...(palette === 'chart' ? {} : { palette }) };
  const hits = rules(css)
    .map((rule, order) => ({ rule, order, spec: Math.max(-1, ...rule.selectors.map((s) => matches(s, attrs) ?? -1)) }))
    .filter((h) => h.spec >= 0)
    .sort((a, b) => a.spec - b.spec || a.order - b.order);
  const out: Record<string, string> = {};
  for (const { rule } of hits) for (const [k, v] of rule.decls) out[k] = v;
  return out;
}

describe('tokens.css', () => {
  for (const [name, { mode, palette, tokens }] of Object.entries(FROZEN)) {
    it(`${name} keeps the owner's colours`, () => {
      const got = resolve(mode, palette);
      expect(Object.fromEntries(TOKENS.map((t) => [t, got[t]]))).toEqual(tokens);
    });
  }

  for (const mode of ['light', 'dark']) {
    it(`earth ${mode} sets all eleven colours itself`, () => {
      const own = rules(css).find((r) => r.selectors.includes(`[data-palette='earth'][data-theme='${mode}']`));
      expect(own).toBeDefined();
      for (const token of COLOURS) expect(own!.decls.get(token), token).toMatch(/^#[0-9a-f]{6}$/);
      // It is a palette of its own: nothing of the orange accent is left.
      const got = resolve(mode, 'earth');
      expect([got.accent, got['accent-edge'], got['accent-ink']]).not.toContain(FROZEN[mode === 'dark' ? 'Warm dark' : 'Warm light'].tokens.accent);
    });
  }
});
