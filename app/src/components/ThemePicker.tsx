import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { SCENES_READY, THEMES, themeById, type MotionLevel, type SceneId, type Theme, type ThemeId } from '../lib/themes';
import { Choices } from './Choices';

/** Each scene's line drawing, on the tile's right where a still theme shows unknown ground. */
const SCENE_ART: Record<SceneId, ReactNode> = {
  paper: <path d="M78 22l26-8-14 22-3-9z M87 27l17-13" />,
  space: (
    <>
      <path d="M84 30c2-10 8-16 16-18-1 8-6 15-14 19z M84 30l-5 2 3-6" />
      <circle cx="70" cy="16" r=".8" />
      <circle cx="108" cy="34" r=".8" />
    </>
  ),
  sea: <path d="M80 30h24l-4 6H84z M92 30V14l9 12h-9 M70 42c4-3 8 3 12 0s8 3 12 0 8 3 12 0" />,
  mirrors: <path d="M70 38l18-22 6 12 14-14 M88 16l-3 26 M94 28l10 14" />,
  grass: (
    <>
      <path d="M72 40v-9 M76 40v-12 M80 40v-8 M84 40v-11 M98 40v-5 M102 40v-4 M106 40v-5" />
      <rect x="88" y="33" width="9" height="5" rx="1" />
    </>
  ),
  wood: (
    <>
      <circle cx="92" cy="26" r="4" />
      <circle cx="92" cy="26" r="9" />
      <circle cx="92" cy="26" r="14" />
    </>
  ),
};

/** A theme as a small printed sheet, in that theme's own tokens: known land, topics, the button colour. */
function Drawing({ theme, animated }: { theme: Theme; animated: boolean }) {
  return (
    <span className="theme-draw" data-theme={theme.mode} data-palette={theme.palette}>
      <svg viewBox="0 0 132 80" width="132" height="80" aria-hidden="true" focusable="false">
        <rect className="td-ground" width="132" height="80" />
        <path className="td-land" d="M14 46c-4-16 10-30 26-28 12 1 22 10 20 24-2 12-14 20-28 18-9-1-16-6-18-14z" />
        <path className="td-ring" d="M24 44c-2-9 6-17 15-16 8 1 13 7 12 14-1 7-8 11-16 10-5-1-10-4-11-8z" />
        <g className="td-dot">
          <circle cx="30" cy="34" r="2.6" />
          <circle cx="42" cy="42" r="2" />
          <circle cx="36" cy="50" r="1.6" />
          <circle cx="50" cy="30" r="1.6" />
        </g>
        {animated ? (
          <g className="td-scene">{SCENE_ART[theme.scene.id]}</g>
        ) : (
          <>
            <path className="td-unknown" d="M76 30c0-8 8-13 16-12 9 1 15 8 13 16-2 7-10 10-18 9-6-1-11-6-11-13z" />
            <g className="td-unknown-dot">
              <circle cx="90" cy="28" r="1.6" />
              <circle cx="98" cy="36" r="1.3" />
            </g>
          </>
        )}
        <rect className="td-bar" x="100" y="64" width="24" height="8" rx="1.5" />
        <rect className="td-frame" x=".5" y=".5" width="131" height="79" />
      </svg>
    </span>
  );
}

interface Tile {
  theme: Theme;
  animated: boolean;
  col: number;
}

const key = (id: ThemeId, animated: boolean) => `${id}:${animated ? 'a' : 's'}`;

/**
 * ADR 0026: the theme picker. Six still themes in a row, each one's animated twin under it, but only for
 * scenes that are built (`scenes`, by default `SCENES_READY`). One radio group: arrows move along a row
 * and between a theme and its twin. Under the tiles, Calm or Lively while an animated theme is chosen.
 */
export function ThemePicker({
  value,
  animated,
  motion,
  onPick,
  onMotion,
  scenes = SCENES_READY,
}: {
  value: ThemeId;
  animated: boolean;
  motion: MotionLevel;
  onPick(id: ThemeId, animated: boolean): void;
  onMotion(motion: MotionLevel): void;
  scenes?: readonly SceneId[];
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const still: Tile[] = THEMES.map((theme, col) => ({ theme, animated: false, col }));
  const twins: Tile[] = still.filter((t) => scenes.includes(t.theme.scene.id)).map((t) => ({ ...t, animated: true }));
  // Saved as animated but the scene is not offered: the still theme is the one in use.
  const chosen = { id: value, animated: animated && scenes.includes(themeById(value).scene.id) };

  const pick = (tile: Tile) => {
    onPick(tile.theme.id, tile.animated);
    buttons.current.get(key(tile.theme.id, tile.animated))?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const at = [...still, ...twins].find((t) => key(t.theme.id, t.animated) === (e.target as HTMLElement).dataset.tile);
    if (!at) return;
    e.preventDefault();
    const row = at.animated ? twins : still;
    const i = row.indexOf(at);
    const next =
      e.key === 'ArrowRight' ? row[(i + 1) % row.length]
      : e.key === 'ArrowLeft' ? row[(i - 1 + row.length) % row.length]
      : e.key === 'ArrowDown' && !at.animated ? twins.find((t) => t.col === at.col)
      : e.key === 'ArrowUp' && at.animated ? still[at.col]
      : undefined;
    if (next) pick(next);
  };

  const tile = (t: Tile) => {
    const on = t.theme.id === chosen.id && t.animated === chosen.animated;
    const name = t.animated ? t.theme.scene.name : t.theme.name;
    // Wide: a row of six, the twins under it. Narrow: three columns, each half's twins under that half
    // (with no twins, two rows of three).
    const rows = twins.length ? 2 : 1;
    const place = { '--c': t.col + 1, '--r': t.animated ? 2 : 1, '--pc': (t.col % 3) + 1, '--pr': (t.col < 3 ? 0 : rows) + (t.animated ? 2 : 1) } as CSSProperties;
    return (
      <button
        key={key(t.theme.id, t.animated)}
        ref={(el) => {
          if (el) buttons.current.set(key(t.theme.id, t.animated), el);
          else buttons.current.delete(key(t.theme.id, t.animated));
        }}
        type="button"
        role="radio"
        aria-checked={on}
        tabIndex={on ? 0 : -1}
        className="theme-tile"
        data-tile={key(t.theme.id, t.animated)}
        style={place}
        onClick={() => pick(t)}
      >
        <Drawing theme={t.theme} animated={t.animated} />
        <span className="theme-name">{name}</span>
      </button>
    );
  };

  return (
    <div className="theme-picker">
      <div className="theme-tiles" role="radiogroup" aria-label="Theme" onKeyDown={onKeyDown}>
        {still.map(tile)}
        {twins.map(tile)}
      </div>
      {chosen.animated && (
        <div className="theme-motion">
          <span className="theme-motion-name">Motion</span>
          <Choices
            label="Motion"
            value={motion}
            options={[
              ['low', 'Calm', 'Slow ambient movement, a rare fly-by'],
              ['high', 'Lively', 'Fly-bys, their traces, and the characters'],
            ]}
            onPick={onMotion}
          />
        </div>
      )}
    </div>
  );
}
