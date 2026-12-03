import { readPalette } from '../lib/theme';
import type { SceneId } from '../lib/themes';
import { loadScene } from './registry';

/**
 * ADR 0029: with an animated theme on, the other screens (Today, Learn, Settings and the rest) keep the still
 * twin's palette and get the scene's quiet static backdrop: a tile drawn once by the scene's `backdrop`, set as
 * `--scene-backdrop` on <html> (themes.css lays it over the still twin's ground). Nothing moves there.
 */
const tiles = new Map<string, string>();

export async function applyBackdrop(id: SceneId): Promise<void> {
  const root = document.documentElement;
  const scene = await loadScene(id);
  const still = () => root.dataset.scene === id;
  if (!scene?.backdrop || !still()) return;
  const { size, draw } = scene.backdrop;
  const p = readPalette(root.dataset.theme === 'light' ? 'light' : 'dark');
  const key = `${id}|${p.bg}|${p.ink}`;
  let url = tiles.get(key);
  if (!url) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    draw(ctx, size, { bg: p.bg, surface: p.surface, ink: p.ink, contour: p.contour, pencil: p.pencil, accent: p.accent, dark: p.name === 'dark' });
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
    if (!blob) return;
    url = URL.createObjectURL(blob);
    tiles.set(key, url);
  }
  if (!still()) return;
  root.style.setProperty('--scene-backdrop', `url(${url})`);
  root.style.setProperty('--scene-backdrop-size', `${size}px ${size}px`);
}
