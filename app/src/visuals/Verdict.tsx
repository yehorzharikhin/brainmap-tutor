import { VERDICT_LABELS, VISUAL_VERDICTS, type VisualKind, type VisualVerdict } from '@brain/core';
import { useEffect, useRef, useState } from 'react';
import { useVerdicts, watchVisualUse } from '../lib/visuals';

/**
 * A3: one quiet line under a visual: did it help? Four words; the chosen one
 * stays marked, and choosing it again takes it back. Later visuals follow
 * these verdicts (Settings → Visuals shows what was learned).
 */
export function VisualVerdict({ kind, vkey, topicId, threadId, demo }: { kind: VisualKind; vkey?: string; topicId?: string; threadId?: string; demo?: boolean }) {
  const stored = useVerdicts((s) => (vkey ? s.verdicts[vkey] : undefined));
  const rate = useVerdicts((s) => s.rate);
  const [local, setLocal] = useState<VisualVerdict | undefined>(undefined);
  const current = demo || !vkey ? local : stored;
  // A23: the figure this line sits in is watched for use (not on /design).
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const figure = line.current?.closest<HTMLElement>('figure');
    if (demo || !vkey || !figure) return;
    return watchVisualUse(figure, { key: vkey, kind, topicId, threadId });
  }, [demo, vkey, kind, topicId, threadId]);
  const choose = (v: VisualVerdict) => {
    const next = current === v ? null : v;
    if (demo || !vkey) setLocal(next ?? undefined);
    else void rate({ key: vkey, kind, verdict: next, topicId, threadId });
  };
  return (
    <div ref={line} className="vz-verdict" role="group" aria-label="Did this visual help?">
      <span className="vz-verdict-q">{current ? 'Noted. Later visuals follow this.' : 'Did this help?'}</span>
      {VISUAL_VERDICTS.map((v) => (
        <button key={v} type="button" className="text-button" aria-pressed={current === v} onClick={() => choose(v)}>
          {VERDICT_LABELS[v]}
        </button>
      ))}
    </div>
  );
}
