import { useEffect, useState } from 'react';
import { IconButton } from './Icon';

/**
 * S-230: pages the tutor wrote. A page opens inside Brain in a frame that is sandboxed twice: the frame's own
 * `sandbox` (scripts, no same origin) and the CSP the server sends with the page (an opaque origin and no network),
 * so a page can draw and react but never read or change the learner's data. "Open in browser" opens the same
 * sandboxed address in a tab.
 */

export interface PageRef {
  id: string;
  title: string;
}

export const pageUrl = (id: string) => `/api/pages/${encodeURIComponent(id)}/raw`;

/** A ```page-ref block's JSON, or null. */
export function parsePageRef(source: string): PageRef | null {
  try {
    const ref = JSON.parse(source) as Partial<PageRef>;
    return typeof ref.id === 'string' && typeof ref.title === 'string' ? { id: ref.id, title: ref.title } : null;
  } catch {
    return null;
  }
}

export function PageViewer({ page, onClose }: { page: PageRef; onClose(): void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog page-viewer" role="dialog" aria-label={page.title}>
        <header className="page-viewer-head">
          <h2>{page.title}</h2>
          <a className="text-button" href={pageUrl(page.id)} target="_blank" rel="noopener noreferrer">
            Open in browser
          </a>
          <IconButton name="close" label="Close" onClick={onClose} autoFocus />
        </header>
        <iframe
          className="page-frame"
          title={page.title}
          src={pageUrl(page.id)}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          allow="fullscreen"
        />
      </div>
    </div>
  );
}

/** A page in a reply or in the topic's list: its title, Open, and Open in browser. */
export function PageCard({ page, compact = false }: { page: PageRef; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`page-card${compact ? ' page-card--compact' : ''}`}>
      <span className="page-card-kind mono">Page</span>
      <button className="page-card-title" onClick={() => setOpen(true)} title="Open it here">
        {page.title}
      </button>
      <span className="page-card-acts">
        <button className="text-button" onClick={() => setOpen(true)}>
          Open
        </button>
        <a className="text-button" href={pageUrl(page.id)} target="_blank" rel="noopener noreferrer" title="Opens in a new tab, still sandboxed">
          Open in browser
        </a>
      </span>
      {open && <PageViewer page={page} onClose={() => setOpen(false)} />}
    </div>
  );
}
