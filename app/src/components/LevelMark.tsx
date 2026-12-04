import { useEffect, useRef, useState } from 'react';
import { LEVEL_MEANS, LEVEL_NAMES, levelLabel } from '../lib/format';
import { Icon } from './Icon';

/**
 * The level mark used everywhere (S-129): a hill seen from above. New is an
 * open point; Basics a solid one; Solid gains a contour line around it;
 * Mastered is solid ground out to the line, the way the land on the map rises
 * with what you know. Four silhouettes that stay apart at 16 pixels.
 */
export function LevelMark({ level, size = 18, color = 'currentColor', label = true }: { level: number; size?: number; color?: string; label?: boolean }) {
  const l = Math.max(0, Math.min(3, Math.round(level)));
  const c = size / 2;
  const stroke = Math.max(1, size / 14);
  const core = size * 0.18;
  return (
    <svg className="level-mark" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role={label ? 'img' : undefined} aria-label={label ? levelLabel(l) : undefined} aria-hidden={label ? undefined : true} style={{ flex: 'none', color }}>
      {l === 0 ? (
        <circle cx={c} cy={c} r={core} fill="none" stroke="currentColor" strokeWidth={stroke} opacity={0.6} />
      ) : (
        <circle cx={c} cy={c} r={core + stroke / 2} fill="currentColor" />
      )}
      {l === 2 && <circle cx={c} cy={c} r={size * 0.36} fill="none" stroke="currentColor" strokeWidth={stroke} />}
      {l >= 3 && (
        <>
          <circle cx={c} cy={c} r={size * 0.3} fill="currentColor" />
          <circle cx={c} cy={c} r={size * 0.46 - stroke / 2} fill="none" stroke="currentColor" strokeWidth={stroke} />
        </>
      )}
    </svg>
  );
}

interface LevelProps {
  level: number;
  /** Steps done and in all on the way to the next level, when known. */
  progress?: { done: number; total: number } | null;
  onSet(level: number): void;
}

/**
 * Your level on a topic: the mark, its name and a thin line of progress to
 * the next level. Only the level you are at is shown; a click opens the four
 * to choose from (keys 0 to 3 do the same on an open topic). S-321: a chevron
 * after the name, and "Change" on hover and focus, say it can be changed.
 */
export function LevelControl({ level, progress, onSet }: LevelProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  const share = progress && progress.total > 0 ? progress.done / progress.total : 0;
  const next = level < 3 ? LEVEL_NAMES[level + 1] : null;
  const way = next && progress && progress.total > 0 ? `, ${progress.done} of ${progress.total} steps to ${next}` : '';

  return (
    <div className="level" ref={ref} data-open={open || undefined}>
      <button className="level-now" aria-haspopup="true" aria-expanded={open} aria-label={`Level: ${LEVEL_NAMES[level]}${way}. Change`} onClick={() => setOpen(!open)} title={`${LEVEL_MEANS[level]} Click to change.`}>
        <LevelMark level={level} size={26} label={false} />
        <span className="level-name">{LEVEL_NAMES[level]}</span>
        <span className="level-change" aria-hidden="true">
          <Icon name="chevron" size={12} />
          <span className="level-change-word">Change</span>
        </span>
        {next && (
          <span className="level-way" aria-hidden="true">
            <i className="level-line">
              <b style={{ width: `${Math.round(share * 100)}%` }} />
            </i>
            <span className="level-next">{next}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="level-choices" role="radiogroup" aria-label="Your level">
          {LEVEL_NAMES.map((name, i) => (
            <button
              key={name}
              role="radio"
              aria-checked={i === level}
              className="level-choice"
              title={LEVEL_MEANS[i]}
              onClick={() => {
                setOpen(false);
                if (i !== level) onSet(i);
              }}
            >
              <LevelMark level={i} size={22} label={false} />
              <span>{name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
