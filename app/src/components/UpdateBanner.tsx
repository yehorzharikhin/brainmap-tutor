import { useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { useUpkeep } from '../lib/upkeep';
import { IconButton } from './Icon';

const SEEN = 'brain.update-result';

/**
 * A newer version online (S-106): one small line with Update. One click backs
 * the data up, updates, checks that nothing was lost and starts Brain again;
 * a failed update puts everything back and says so.
 */
export function UpdateBanner() {
  const update = useUpkeep((s) => s.update);
  const [hidden, setHidden] = useState(false);
  const showToast = useApp((s) => s.showToast);

  useEffect(() => {
    void useUpkeep.getState().loadUpdate();
    // The check runs in the background after Brain starts: ask once more a little later.
    const timer = setTimeout(() => void useUpkeep.getState().loadUpdate(), 30_000);
    return () => clearTimeout(timer);
  }, []);

  // Said once after the restart: how the update went.
  useEffect(() => {
    if (!update?.last || !update.current) return;
    const mark = `${update.last}:${update.current}`;
    try {
      if (localStorage.getItem(SEEN) === mark) return;
      localStorage.setItem(SEEN, mark);
    } catch {
      // Private mode: it may be said again.
    }
    if (update.last === 'ok') showToast('Brain is updated. All your data is kept.');
    else showToast('The update did not work. Everything was put back as it was.', { failed: true });
  }, [update, showToast]);

  if (!update || update.behind === 0 || !update.canUpdate || hidden) return null;
  return (
    <div className="update-banner" role="status">
      <span>A new version of Brain is ready.</span>
      <button
        className="text-button"
        onClick={async () => {
          const error = await useUpkeep.getState().applyUpdate();
          if (error) showToast(error, { failed: true });
        }}
      >
        Update
      </button>
      <IconButton name="close" label="Not now" size={12} onClick={() => setHidden(true)} />
    </div>
  );
}
