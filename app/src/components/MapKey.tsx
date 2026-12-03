import { useEffect, useState } from 'react';
import { LEVEL_NAMES } from '../lib/format';
import { useApp } from '../lib/store';
import { Icon } from './Icon';
import { LevelMark } from './LevelMark';

/**
 * The key to the map (S-132, S-211): a small flight of steps until the pointer
 * rests on it, then it unfolds in place and folds again the moment the pointer
 * leaves. A click or the keyboard opens it too. While open, the map's names keep clear of it (`keyOpen`).
 */
export function MapKey({ fogged }: { fogged: number }) {
  const fog = useApp((s) => s.fog);
  const toggleFog = useApp((s) => s.toggleFog);
  const setKeyOpen = useApp((s) => s.setKeyOpen);
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState(false);
  const open = held || over;
  useEffect(() => {
    setKeyOpen(open);
    return () => setKeyOpen(false);
  }, [open, setKeyOpen]);

  return (
    <aside className="mapkey" data-open={open} onMouseEnter={() => setOver(true)} onMouseLeave={() => (setOver(false), setHeld(false))} onKeyDown={(e) => e.key === 'Escape' && (setOver(false), setHeld(false))}>
      {open && (
        <div className="mapkey-body">
          <ul className="mapkey-levels" aria-label="Levels">
            {LEVEL_NAMES.map((name, i) => (
              <li key={name}>
                <LevelMark level={i} size={20} label={false} />
                {name}
              </li>
            ))}
          </ul>
          <dl className="mapkey-list">
            <dt>
              <span className="mapkey-next" />
            </dt>
            <dd>A best next step, numbered in order</dd>
            <dt>
              <span className="mapkey-ring" />
            </dt>
            <dd>A basic that holds you back</dd>
            <dt>
              <span className="mapkey-ring-deep" />
            </dt>
            <dd>A weak topic under it, fainter further down</dd>
            <dt>
              <span className="mapkey-course" />
            </dt>
            <dd>In the course you chose</dd>
            <dt>
              <span className="mapkey-open" />
            </dt>
            <dd>Unexplored, next to what you know</dd>
            <dt>
              <span className="mapkey-route" />
            </dt>
            <dd>What a topic builds on and opens</dd>
          </dl>
          <label className="mapkey-fog" title={`Dims topics more than two steps past anything you know. ${fogged === 0 ? 'Nothing is that far right now.' : `${fogged} ${fogged === 1 ? 'topic is' : 'topics are'} right now.`}`}>
            <input type="checkbox" checked={fog} onChange={toggleFog} />
            Fog over what is far off
          </label>
        </div>
      )}
      {/* S-189: no word, the level mark itself says "this is what the marks mean"; how to move the map is in its tooltip. */}
      <button
        className="mapkey-toggle"
        onClick={() => setHeld(!held)}
        aria-expanded={open}
        aria-label="Map key"
        title="What the marks mean. Drag to move, click a name to focus, double-click a topic to pin it."
      >
        <Icon name="steps" size={18} />
      </button>
    </aside>
  );
}
