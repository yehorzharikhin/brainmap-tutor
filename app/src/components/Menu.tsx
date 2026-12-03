import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  id: string;
  label: string;
}

/**
 * A small menu under a button (S-227, S-229): the upload kinds, the download
 * formats. Words in a list on the surface, a hairline round it; arrow keys
 * move, Enter chooses, Esc and a click elsewhere close it.
 */
export function MenuButton({
  icon,
  text,
  label,
  items,
  onSelect,
  disabled,
  className = '',
  align = 'end',
  side = 'below',
  size = 15,
}: {
  /** An icon-only trigger (named by `label`), or `text` for a word. */
  icon?: IconName;
  text?: string;
  label: string;
  items: MenuItem[];
  onSelect(id: string): void;
  disabled?: boolean;
  className?: string;
  /** Which edge of the button the menu lines up with. */
  align?: 'start' | 'end';
  /** Opens upward near the foot of the screen (the composer). */
  side?: 'below' | 'above';
  size?: number;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      // The menu closes first; the dialog or panel under it stays.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus();
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <span className={`menu-box ${className}`.trim()} ref={box} onKeyDown={open ? onKey : undefined}>
      <button
        ref={trigger}
        type="button"
        className={icon ? 'icon-button' : 'text-button'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={icon ? label : undefined}
        title={label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon ? <Icon name={icon} size={size} /> : text}
      </button>
      {open && (
        <ul className="menu" role="menu" aria-label={label} ref={list} data-align={align} data-side={side}>
          {items.map((item) => (
            <li key={item.id} role="none">
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close(true);
                  onSelect(item.id);
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
