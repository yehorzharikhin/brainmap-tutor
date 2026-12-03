export type ThemeName = 'dark' | 'light';

/** Colours the canvas needs, read from the CSS tokens so there is one source of truth. */
export interface Palette {
  name: ThemeName;
  bg: string;
  surface: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  /** Contour lines and the glow of known ground. */
  contour: string;
  /** Estimates and unknown ground. */
  pencil: string;
  accent: string;
  missing: string;
  /** Strengths (0..1) of a course's mark: its accent halo and the pulse of the topic pointed at. */
  markHalo: number;
  markPulse: number;
  domain(id: string, hue?: number): string;
}

const lin2s = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** OKLCH to a hex colour, reducing chroma until it fits in sRGB. */
export function oklchToHex(l: number, chroma: number, hueDeg: number): string {
  const rad = (hueDeg * Math.PI) / 180;
  for (let c = chroma; c >= 0; c -= 0.004) {
    const a = c * Math.cos(rad);
    const b = c * Math.sin(rad);
    const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
      -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
      -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
    ];
    if (rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4)) {
      return (
        '#' +
        rgb
          .map((v) =>
            Math.round(lin2s(Math.min(1, Math.max(0, v))) * 255)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
      );
    }
  }
  return '#888888';
}

/** `#rrggbb` plus alpha as an rgba() string. */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function readPalette(name: ThemeName): Palette {
  const style = getComputedStyle(document.documentElement);
  const token = (key: string) => style.getPropertyValue(key).trim();
  const cache = new Map<string, string>();
  return {
    name,
    bg: token('--bg'),
    surface: token('--surface'),
    ink: token('--ink'),
    // The canvas needs plain colours; strengths are applied as alpha where they are used.
    ink2: token('--ink'),
    ink3: token('--ink'),
    line: token('--line'),
    contour: token('--contour'),
    pencil: token('--pencil'),
    accent: token('--accent'),
    missing: token('--missing'),
    markHalo: (parseFloat(token('--mark-halo')) || 30) / 100,
    markPulse: (parseFloat(token('--mark-pulse')) || 85) / 100,
    domain(id, hue = 250) {
      let color = cache.get(id);
      if (!color) {
        // Domains without a hand-tuned token (added later by the learner) derive from their hue.
        color = token(`--d-${id}`) || oklchToHex(name === 'dark' ? 0.66 : 0.54, 0.13, hue);
        cache.set(id, color);
      }
      return color;
    },
  };
}
