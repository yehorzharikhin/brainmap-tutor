import type { ReactNode } from 'react';

/**
 * Brain's icons: one thin stroke on a 16-unit grid, in the text colour, like
 * the marks on a chart. Decorative by default; an icon-only button names
 * itself with `aria-label` and a tooltip.
 */
const PATHS = {
  mic: (
    <>
      <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2M5.6 14.7h4.8" />
    </>
  ),
  attach: <path d="M13 7.4 7.9 12.5a3 3 0 0 1-4.3-4.3l5.4-5.4a2 2 0 0 1 2.9 2.9L6.6 11a1 1 0 0 1-1.5-1.5l4.7-4.7" />,
  link: <path d="M6.8 9.2a3 3 0 0 0 4.3 0l2.2-2.2a3 3 0 0 0-4.3-4.3l-.9.9M9.2 6.8a3 3 0 0 0-4.3 0L2.7 9a3 3 0 0 0 4.3 4.3l.9-.9" />,
  plus: <path d="M8 3v10M3 8h10" />,
  // Settings: two sliders, like the marks on a chart.
  settings: (
    <>
      <path d="M2.5 4.5h1.4M7.1 4.5h6.4M2.5 11.5h6.4M12.1 11.5h1.4" />
      <circle cx="5.5" cy="4.5" r="1.6" />
      <circle cx="10.5" cy="11.5" r="1.6" />
    </>
  ),
  minus: <path d="M3 8h10" />,
  fit: <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.4 10.4 3.4 3.4" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
    </>
  ),
  moon: <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" />,
  trash: <path d="M2.8 4.5h10.4M6.3 4.5V2.8h3.4v1.7M4.2 4.5l.6 8.7h6.4l.6-8.7M6.8 7v3.8M9.2 7v3.8" />,
  close: <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />,
  check: <path d="m3 8.5 3.2 3.2L13 4.8" />,
  /* Steps going up: the key to the map's levels. */
  steps: <path d="M2 13.5h3.5V10H9V6.5h3.5V3H14" />,
  chevron: <path d="m6 3.5 4.5 4.5L6 12.5" />,
  panel: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1" />
      <path d="M6 3v10" />
    </>
  ),
  map: <path d="m2 4 4-1.5 4 1.5 4-1.5V12l-4 1.5L6 12l-4 1.5ZM6 2.5V12M10 4v9.5" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
      <path d="M10.5 5.5v-3h-8v8h3" />
    </>
  ),
  more: (
    <>
      <circle cx="3.5" cy="8" r="0.6" />
      <circle cx="8" cy="8" r="0.6" />
      <circle cx="12.5" cy="8" r="0.6" />
    </>
  ),
  stop: <rect x="4" y="4" width="8" height="8" rx="1" />,
  download: <path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10" />,
  upload: <path d="M8 11V3M4.8 6.2 8 3l3.2 3.2M3 13.5h10" />,
  /* S-228: the panel opens to most of the screen, and back. */
  expand: <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />,
  collapse: <path d="M13.5 2.5 9 7M9 3.5V7h3.5M2.5 13.5 7 9M7 12.5V9H3.5" />,
  code: <path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />,
  undo: <path d="M5.5 3 2.5 6l3 3M2.5 6h6.8a4 4 0 0 1 0 8H7" />,
  // Three discs held together: a cluster of topics, as the map draws them.
  cluster: (
    <>
      <circle cx="8" cy="5" r="2.6" />
      <circle cx="4.6" cy="10.8" r="2.6" />
      <circle cx="11.4" cy="10.8" r="2.6" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

/** A button that is only an icon: named for screen readers, explained on hover. */
export function IconButton({ name, label, size, className = '', ...rest }: { name: IconName; label: string; size?: number } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={`icon-button ${className}`.trim()} aria-label={label} title={rest.title ?? label}>
      <Icon name={name} size={size} />
    </button>
  );
}
