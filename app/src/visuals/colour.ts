import { useEffect, useState } from 'react';

/** sRGB, 0-255. */
export type Rgb = [number, number, number];

const toLin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLin = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function toOklab([r, g, b]: Rgb): Rgb {
  const [lr, lg, lb] = [toLin(r), toLin(g), toLin(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromOklab([L, A, B]: Rgb): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(fromLin(v))));
  return [clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

/** `a` to `b` by `t` (0-1), mixed in OKLab so the steps look even. */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const p = toOklab(a);
  const q = toOklab(b);
  return fromOklab([0, 1, 2].map((k) => p[k]! + (q[k]! - p[k]!) * t) as Rgb);
}

export const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;

const luminance = ([r, g, b]: Rgb) => 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
export const contrast = (a: Rgb, b: Rgb) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

/** Of two inks, the one that reads better on `ground`. */
export const inkOn = (ground: Rgb, ink: Rgb, paper: Rgb): Rgb => (contrast(ground, ink) >= contrast(ground, paper) ? ink : paper);

/** The resolved colours of some custom properties, as seen from `el` (tokens are read, never copied). */
export function readColours<K extends string>(el: Element, names: readonly K[]): Record<K, Rgb> {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  el.appendChild(probe);
  const out = {} as Record<K, Rgb>;
  for (const n of names) {
    probe.style.color = `var(--${n})`;
    const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/.exec(getComputedStyle(probe).color);
    out[n] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [128, 128, 128];
  }
  probe.remove();
  return out;
}

/** A number that changes whenever the theme or palette does, so colours computed from tokens are computed again. */
export function useThemeTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setTick((n) => n + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    return () => observer.disconnect();
  }, []);
  return tick;
}
