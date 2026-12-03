/**
 * A small, safe formula evaluator for visual specs (ADR 0012): arithmetic,
 * a fixed list of functions and constants, and the variables a spec declares
 * (x, t, its sliders). Nothing a model writes is ever run as code: no
 * property access, no calls outside the list, no names it did not declare.
 */

export type Env = Record<string, number>;
export type Formula = (env: Env) => number;

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, exp: Math.exp, ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2,
  sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max, floor: Math.floor, ceil: Math.ceil, round: Math.round,
  sign: Math.sign, hypot: Math.hypot, pow: Math.pow,
  /** 1 where x ≥ 0, else 0: lets a model write piecewise rules. */
  step: (x: number) => (x >= 0 ? 1 : 0),
  clamp: (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi),
  /** if(c, a, b): a when c > 0, else b. */
  if: (c: number, a: number, b: number) => (c > 0 ? a : b),
  /** rnd(k): a fixed pseudo-random number in [0, 1) for each k, the same every time (spread bodies with rnd(i)). */
  rnd: (k: number) => {
    let h = Math.imul(Math.floor(k * 1000) ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  },
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

// S-292: comparisons and && || as well (models write if(z>1.96,1,0) whatever the prompt says); they give 1 or 0.
const TOKEN = /\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[a-z_][a-z0-9_]*|\*\*|<=|>=|==|!=|&&|\|\||[-+*/^(),%<>]/gi;

/**
 * Compiles `source` into a function of an environment. `names` are the
 * variables it may read; anything else is an error in plain words.
 */
export function compileFormula(source: string, names: readonly string[]): Formula {
  if (source.length > 400) throw new Error('formula too long');
  const tokens = source.match(TOKEN) ?? [];
  if (tokens.join('') !== source.replace(/\s+/g, '')) throw new Error('unexpected character');
  const allowed = new Set(names);
  let i = 0;
  const peek = () => tokens[i];
  const take = (t?: string) => {
    const tok = tokens[i++];
    if (t && tok !== t) throw new Error(`expected ${t}`);
    return tok;
  };
  const primary = (): Formula => {
    const tok = take();
    if (tok === undefined) throw new Error('unexpected end');
    if (/^[\d.]/.test(tok)) {
      const n = Number(tok);
      return () => n;
    }
    if (tok === '(') {
      const inner = either();
      take(')');
      return inner;
    }
    const low = tok.toLowerCase();
    if (peek() === '(' && Object.hasOwn(FUNCS, low)) {
      const fn = FUNCS[low]!;
      take('(');
      const args: Formula[] = [either()];
      while (peek() === ',') {
        take(',');
        args.push(either());
      }
      take(')');
      return (env) => fn(...args.map((a) => a(env)));
    }
    if (allowed.has(tok)) return (env) => env[tok] ?? NaN;
    if (Object.hasOwn(CONSTS, low)) {
      const c = CONSTS[low]!;
      return () => c;
    }
    throw new Error(`unknown name ${tok}`);
  };
  const unary = (): Formula => {
    if (peek() === '-') {
      take();
      const v = unary();
      return (env) => -v(env);
    }
    if (peek() === '+') take();
    return power();
  };
  const power = (): Formula => {
    const base = primary();
    if (peek() === '^' || peek() === '**') {
      take();
      const exp = unary();
      return (env) => base(env) ** exp(env);
    }
    return base;
  };
  const product = (): Formula => {
    let left = unary();
    // Implicit multiplication: 2x, 3(x+1), x y.
    while (peek() === '*' || peek() === '/' || peek() === '%' || (peek() !== undefined && /^[a-z_(\d.]/i.test(peek()!))) {
      const op = peek() === '*' || peek() === '/' || peek() === '%' ? take() : '*';
      const right = unary();
      const l = left;
      left = op === '*' ? (env) => l(env) * right(env) : op === '/' ? (env) => l(env) / right(env) : (env) => l(env) % right(env);
    }
    return left;
  };
  const sum = (): Formula => {
    let left = product();
    while (peek() === '+' || peek() === '-') {
      const op = take();
      const right = product();
      const l = left;
      left = op === '+' ? (env) => l(env) + right(env) : (env) => l(env) - right(env);
    }
    return left;
  };
  const CMP: Record<string, (a: number, b: number) => boolean> = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };
  const compare = (): Formula => {
    let left = sum();
    while (peek() !== undefined && Object.hasOwn(CMP, peek()!)) {
      const test = CMP[take()!]!;
      const right = sum();
      const l = left;
      left = (env) => (test(l(env), right(env)) ? 1 : 0);
    }
    return left;
  };
  const both = (): Formula => {
    let left = compare();
    while (peek() === '&&') {
      take();
      const right = compare();
      const l = left;
      left = (env) => (l(env) > 0 && right(env) > 0 ? 1 : 0);
    }
    return left;
  };
  function either(): Formula {
    let left = both();
    while (peek() === '||') {
      take();
      const right = both();
      const l = left;
      left = (env) => (l(env) > 0 || right(env) > 0 ? 1 : 0);
    }
    return left;
  }
  const root = either();
  if (i < tokens.length) throw new Error(`unexpected ${tokens[i]}`);
  return root;
}

/** A number, or a formula over the given names: what spec fields such as a capacity or a coordinate may hold. */
export type Value = number | string;

export function compileValue(value: Value, names: readonly string[]): Formula {
  if (typeof value === 'number') return () => value;
  const trimmed = value.trim();
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(trimmed)) {
    const n = Number(trimmed);
    return () => n;
  }
  return compileFormula(trimmed, names);
}

/** Compiles an expression in `x` (the 4B plot format). */
export function compileExpression(source: string): (x: number) => number {
  const f = compileFormula(source, ['x']);
  return (x) => f({ x });
}
