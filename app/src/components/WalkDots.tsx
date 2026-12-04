import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * S-318: the dots of a walk or an exam, one per topic. With more than fit,
 * the row scrolls on its own, fades at the cut edges and keeps the topic
 * you are on in the middle, instead of running off the screen.
 */
export function WalkDots({ label, here, children }: { label: string; here: string | null; children: ReactNode }) {
  const list = useRef<HTMLOListElement>(null);
  const [cut, setCut] = useState<{ start: boolean; end: boolean }>({ start: false, end: false });

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => setCut({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
    const current = el.querySelector<HTMLElement>('[aria-current], [data-here]');
    if (current && el.scrollWidth > el.clientWidth) {
      const li = current.closest('li') ?? current;
      el.scrollLeft = li.offsetLeft - el.offsetLeft - (el.clientWidth - li.offsetWidth) / 2;
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      resize.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [here]);

  return (
    <ol ref={list} className="walk-dots" aria-label={label} data-cut-start={cut.start || undefined} data-cut-end={cut.end || undefined}>
      {children}
    </ol>
  );
}
