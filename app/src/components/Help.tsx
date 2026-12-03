import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDictation } from '../lib/dictation';
import { readImage } from '../lib/files';
import { diagnosticsText, TOUR, useHelp, type Changes } from '../lib/help';
import { useSettings } from '../lib/settings';
import { useApp } from '../lib/store';
import { Icon, IconButton } from './Icon';
import { MicButton } from './MicButton';

/**
 * Send feedback (S-122): a few words, an optional picture, and what runs
 * here. It is saved as a file on this computer; a GitHub issue draft is one
 * click further, for the learner to read and submit. Brain sends nothing.
 */
export function FeedbackDialog() {
  const open = useHelp((s) => s.feedback);
  const close = () => useHelp.getState().openFeedback(false);
  const [text, setText] = useState('');
  const [withDiag, setWithDiag] = useState(true);
  const [diag, setDiag] = useState<string | null>(null);
  const [picture, setPicture] = useState<{ mime: string; data: string; url: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ file: string; issueUrl: string | null; sent: boolean | null } | null>(null);
  // S-214: with a form link set by the author, Send delivers it; otherwise it is kept here.
  const [canSend, setCanSend] = useState(false);
  const dictation = useDictation(text, setText);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setSaved(null);
    setError(null);
    setDiag(null);
    void fetch('/api/feedback/config')
      .then((r) => r.json())
      .then((c: { canSend?: boolean }) => setCanSend(c.canSend === true))
      .catch(() => setCanSend(false));
  }, [open]);
  if (!open) return null;

  const attach = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const img = await readImage(file);
      setPicture({ mime: img.mime, data: img.data, url: img.url, name: file.name || 'Screenshot' });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const send = async () => {
    if (busy) return;
    // Words still being spoken are written down first.
    const said = dictation.settle ? await dictation.settle() : text;
    if (!said.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: said, page: `${location.pathname}${location.search}`, browser: navigator.userAgent, webdriver: navigator.webdriver === true, diagnostics: withDiag, ...(picture ? { screenshot: { mime: picture.mime, data: picture.data } } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { file?: string; issueUrl?: string | null; sent?: boolean | null; error?: string };
      if (!res.ok || !body.file) throw new Error(body.error ?? 'It could not be saved. Check that Brain is still running.');
      setSaved({ file: body.file, issueUrl: body.issueUrl ?? null, sent: body.sent ?? null });
      setText('');
      setPicture(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog feedback" role="dialog" aria-label="Send feedback" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())} onPaste={(e) => void attach([...e.clipboardData.files][0])}>
        <header className="review-head">
          <h2>Send feedback</h2>
          <IconButton name="close" label="Close" onClick={close} />
        </header>
        {saved ? (
          <>
            <p className="feedback-saved">
              <Icon name="check" size={14} /> {saved.sent ? 'Sent. Thank you.' : 'Saved on this computer'}
            </p>
            {saved.sent === false && <p className="feedback-note">It could not be sent just now (no internet?). It is kept here; the button below sends it another way.</p>}
            <p className="mono feedback-path" title={saved.file}>
              …/{saved.file.split(/[\\/]/).slice(-2).join('/')}
            </p>
            {saved.issueUrl && !saved.sent && <p className="feedback-note">To send it to the makers: the button opens GitHub in your browser with your words filled in. Nothing is sent until you submit it there.</p>}
            <div className="review-foot">
              {saved.issueUrl && !saved.sent && (
                <a className="btn btn-primary" href={saved.issueUrl} target="_blank" rel="noreferrer" title="Opens a draft on GitHub with your words filled in. Nothing is sent until you submit it there.">
                  Open a GitHub issue draft
                </a>
              )}
              <button className="text-button" onClick={close}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea autoFocus rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="What happened, or what you wish it did…" aria-label="Your feedback" />
            <div className="feedback-tools">
              <MicButton dictation={dictation} />
              <IconButton name="attach" label="Attach a screenshot (or paste one)" onClick={() => picker.current?.click()} />
              <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => (void attach(e.target.files?.[0]), (e.target.value = ''))} data-testid="feedback-picture" />
              {picture && (
                <span className="feedback-picture">
                  <img src={picture.url} alt="" />
                  {picture.name}
                  <IconButton name="close" size={11} label="Remove the picture" onClick={() => setPicture(null)} />
                </span>
              )}
              <label className="feedback-diag" title="The version, your system, which AI is connected and the last errors. No keys, no notes, nothing you wrote.">
                <button type="button" className="tick" role="switch" aria-checked={withDiag} aria-label="Include diagnostics" onClick={() => setWithDiag(!withDiag)}>
                  <Icon name="check" size={13} />
                </button>
                Diagnostics
              </label>
              {withDiag && (
                <button className="text-button" onClick={() => (diag ? setDiag(null) : void diagnosticsText().then(setDiag))} aria-expanded={diag !== null}>
                  {diag ? 'Hide' : 'See them'}
                </button>
              )}
            </div>
            {diag && withDiag && <pre className="feedback-diagnostics mono">{diag}</pre>}
            {error && <p className="dialog-error">{error}</p>}
            <div className="review-foot">
              <button className="btn btn-primary" disabled={(!text.trim() && !dictation.listening) || busy} onClick={() => void send()}>
                {canSend ? (busy ? 'Sending…' : 'Send') : busy ? 'Saving…' : 'Save'}
              </button>
              <span className="feedback-note">{canSend ? 'Goes to Brain’s author; a copy stays here' : 'Stays on this computer'}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * What's new (S-123): once after an update, one card with the changes. A
 * learner who has not studied yet has nothing to compare with and is not
 * shown it. It can be reopened from Settings.
 */
export function WhatsNew() {
  const changes = useHelp((s) => s.changes);
  const loaded = useSettings((s) => s.loaded);
  useEffect(() => {
    if (!loaded) return;
    void fetch('/api/whats-new')
      .then((r) => r.json())
      .then((d: { latest: Changes | null; fresh: boolean }) => {
        const settings = useSettings.getState();
        if (!d.latest || settings.seen.whatsNew === d.latest.id) return;
        if (d.fresh || !settings.seen.whatsNew) {
          // Nothing to compare with (a new learner, or the first version that keeps track): note it quietly.
          void settings.save({ seen: { whatsNew: d.latest.id } });
          return;
        }
        useHelp.getState().showChanges(d.latest);
      })
      .catch(() => {});
  }, [loaded]);
  if (!changes) return null;
  const dismiss = () => {
    void useSettings.getState().save({ seen: { whatsNew: changes.id } });
    useHelp.getState().showChanges(null);
  };
  return (
    <aside className="whats-new" aria-label="What's new">
      <h2>What's new</h2>
      <ul>
        {changes.items.slice(0, 4).map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <button className="text-button" onClick={dismiss}>
        Got it
      </button>
    </aside>
  );
}

/**
 * The tour (S-124, S-205): about a minute, one sentence per place. A small
 * card, a ring around what it talks about; before it changes screens, a
 * pointer travels to the tab and presses it, so the newcomer sees where to
 * click. Next, Back, or Skip at any time.
 */
export function Tour() {
  const step = useHelp((s) => s.tour);
  const screen = useApp((s) => s.screen);
  const sample = useApp((s) => s.sample);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number; press: boolean; at: { x: number; y: number; w: number; h: number } } | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const timers = useRef<number[]>([]);
  const current = step !== null ? TOUR[step] : undefined;

  useLayoutEffect(() => {
    if (!current) return;
    let frame = 0;
    let tries = 0;
    const find = () => {
      // The first of the targets that is on screen (a list in a selector would give document order, not ours).
      const el = (current.target ?? '').split(' | ').map((sel) => (sel ? document.querySelector(sel) : null)).find((x) => x && x.getBoundingClientRect().width > 0) ?? null;
      const r = el?.getBoundingClientRect();
      if (r && r.width > 0) setBox({ x: r.left, y: r.top, w: r.width, h: r.height });
      else {
        setBox(null);
        // The screen may still be drawing (the map, a list being loaded).
        if (++tries < 40) frame = window.setTimeout(find, 100);
      }
    };
    find();
    window.addEventListener('resize', find);
    return () => {
      window.clearTimeout(frame);
      window.removeEventListener('resize', find);
    };
  }, [current, screen]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (step !== null) cardRef.current?.focus({ preventScroll: true });
  }, [step]);

  if (step === null || !current) return null;
  const end = (how: 'done' | 'skipped') => {
    timers.current.forEach((t) => window.clearTimeout(t));
    setPointer(null);
    useHelp.getState().endTour(how);
  };
  /** To another step; when that means another screen, the pointer goes to its tab and presses it first. */
  const go = (to: number) => {
    const next = TOUR[to];
    const via = next?.via && next.screen !== screen ? document.querySelector(next.via) : null;
    const from = nextRef.current?.getBoundingClientRect();
    // A press while the pointer is still on its way is not lost: the trip is cut short.
    timers.current.forEach((t) => window.clearTimeout(t));
    if (pointer) setPointer(null);
    if (!via || !from || pointer || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return useHelp.getState().tourTo(to);
    const r = via.getBoundingClientRect();
    setBox(null);
    const at = { x: r.left, y: r.top, w: r.width, h: r.height };
    setPointer({ x: from.left + from.width / 2, y: from.top + from.height / 2, press: false, at });
    timers.current = [
      window.setTimeout(() => setPointer({ x: r.left + r.width / 2, y: r.top + r.height / 2 + 2, press: false, at }), 30),
      window.setTimeout(() => setPointer((p) => p && { ...p, press: true }), 800),
      window.setTimeout(() => {
        useHelp.getState().tourTo(to);
        setPointer(null);
      }, 1250),
    ];
  };
  const last = step === TOUR.length - 1;
  // The card keeps one place, the bottom right corner, so it never covers what it talks about; it goes to the top
  // right only when the thing it points at is down there itself.
  const W = 330;
  const low = box !== null && box.y + box.h > window.innerHeight - 260;

  return (
    <>
      {box && !pointer && <div className="tour-ring" style={{ left: box.x - 4, top: box.y - 4, width: box.w + 8, height: box.h + 8 }} aria-hidden="true" />}
      {pointer && <div className="tour-where" style={{ left: pointer.at.x - 8, top: pointer.at.y - 5, width: pointer.at.w + 16, height: pointer.at.h + 10 }} aria-hidden="true" />}
      {pointer && (
        <div className="tour-pointer" data-press={pointer.press || undefined} style={{ transform: `translate(${pointer.x}px, ${pointer.y}px)` }} aria-hidden="true">
          <svg width="26" height="31" viewBox="0 0 22 26">
            <path d="M2 2 L2 20 L7 15.5 L10.5 23.5 L13.5 22 L10 14.5 L17 14.5 Z" />
          </svg>
        </div>
      )}
      <aside className="tour" role="dialog" aria-label={`Tour, ${step + 1} of ${TOUR.length}: ${current.title}`} data-at={low ? 'top' : 'bottom'} data-sample={sample || undefined} style={{ width: W }} ref={cardRef}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.stopPropagation(), end('skipped'));
          else if (e.target !== e.currentTarget) return;
          else if (e.key === 'Enter' || e.key === 'ArrowRight') last ? end('done') : go(step + 1);
          else if (e.key === 'ArrowLeft' && step > 0) useHelp.getState().tourTo(step - 1);
        }}
      >
        <p className="tour-count mono">
          {step + 1} / {TOUR.length}
          {sample && <span className="tour-sample">Example map, not yours</span>}
        </p>
        <h2>{current.title}</h2>
        <p>{current.text}</p>
        <div className="review-foot">
          <button ref={nextRef} className={last && sample ? 'btn btn-primary' : 'btn'} onClick={() => (last ? end('done') : go(step + 1))}>
            {last ? (sample ? 'Connect my AI' : 'Done') : 'Next'}
          </button>
          {step > 0 && (
            <button className="text-button" onClick={() => useHelp.getState().tourTo(step - 1)}>
              Back
            </button>
          )}
          {!last && (
            <button className="text-button tour-skip" onClick={() => end('skipped')}>
              Skip
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
