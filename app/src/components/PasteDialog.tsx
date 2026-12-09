import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { api, EditRefused, type PastePreview } from '../lib/api';
import { useDictation } from '../lib/dictation';
import { DOCUMENT_ACCEPT, IMAGE_TYPES, isImage, readDocument, readImage, sizeNote, type ImageType } from '../lib/files';
import { levelLabel } from '../lib/format';
import { useApp } from '../lib/store';
import { LevelMark } from './LevelMark';
import { IconButton } from './Icon';
import { MicButton } from './MicButton';
import { MathText } from './RichText';

interface Source {
  id: number;
  name: string;
  status: 'reading' | 'ready' | 'failed';
  kind?: 'text' | 'image';
  text?: string;
  chars?: number;
  pages?: number;
  truncated?: boolean;
  image?: { mime: ImageType; data: string; url: string };
  error?: string;
}

type Read = PastePreview & { by?: 'block' | 'model' };

/** Web addresses on a line of their own, or the whole text: a shared chat to read (at most three). */
export const linksIn = (text: string) => [...new Set(text.match(/https?:\/\/[^\s<>"')]+/g) ?? [])].slice(0, 3);

let ids = 0;

/**
 * A session result from any AI (S-196): Brain's own result block, or simply
 * what Claude, ChatGPT, Cursor or another chat said, typed, spoken, pasted,
 * a link to the shared chat or a screenshot. Brain's own block is checked as
 * it is typed; anything else is read by the learner's AI on "Read". Nothing
 * is kept before "Apply", and Apply can be undone.
 */
export function PasteDialog() {
  const paste = useApp((s) => s.paste);
  const close = () => useApp.getState().openPaste(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Source[]>([]);
  const [preview, setPreview] = useState<Read | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<'read' | 'apply' | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController | null>(null);
  const dictation = useDictation(text, setText);

  useEffect(() => {
    setText(paste?.text ?? '');
    setFiles([]);
    setPreview(null);
    setProblem(null);
    setBusy(null);
    return () => reading.current?.abort();
  }, [paste]);

  // Brain's own result block shows at once, without the AI.
  useEffect(() => {
    if (!paste || text.trim().length < 2 || files.length > 0) return;
    let current = true;
    const timer = setTimeout(() => {
      api
        .pastePreview(text)
        .then((p) => current && (setPreview({ ...p, by: 'block' }), setProblem(null)))
        .catch((e) => {
          if (!current) return;
          // A read by the AI may have landed first: that one stays.
          setPreview((shown) => (shown?.by === 'model' ? shown : null));
          // Plain words are not an error: the AI reads them on "Read".
          if (!(e instanceof EditRefused) || !/No session result/.test(e.message)) setProblem(e instanceof EditRefused ? e.message : 'Brain is not answering.');
          else setProblem(null);
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [paste, text, files.length]);

  if (!paste) return null;

  const edited = (next: string) => {
    setText(next);
    if (preview?.by === 'model') setPreview(null);
  };

  const add = async (list: Iterable<File>) => {
    if (preview?.by === 'model') setPreview(null);
    for (const file of list) {
      const id = ++ids;
      setFiles((all) => [...all, { id, name: file.name || 'Pasted picture', status: 'reading' }]);
      const update = (patch: Partial<Source>) => setFiles((all) => all.map((f) => (f.id === id ? { ...f, ...patch } : f)));
      try {
        if (isImage(file)) update({ status: 'ready', kind: 'image', image: await readImage(file) });
        else update({ status: 'ready', kind: 'text', ...(await readDocument(file)) });
      } catch (e) {
        update({ status: 'failed', error: (e as Error).message });
      }
    }
  };
  const remove = (id: number) => {
    setFiles((all) => all.filter((f) => f.id !== id));
    if (preview?.by === 'model') setPreview(null);
  };
  const onPaste = (e: ClipboardEvent) => {
    const pasted = [...e.clipboardData.files];
    if (pasted.length === 0) return;
    e.preventDefault();
    void add(pasted);
  };
  const onDrop = (e: DragEvent) => {
    if (e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    void add(e.dataTransfer.files);
  };

  const ready = files.filter((f) => f.status === 'ready');
  const canRead = !busy && files.every((f) => f.status !== 'reading') && (text.trim().length >= 20 || ready.length > 0 || linksIn(text).length > 0);

  const read = async () => {
    setBusy('read');
    setProblem(null);
    const controller = new AbortController();
    reading.current = controller;
    try {
      const words = await dictation.settle?.();
      const said = typeof words === 'string' ? words : text;
      // A shared chat link is read as a page first (public pages only).
      const pages = await Promise.all(
        linksIn(said).map(async (url) => {
          const res = await fetch('/api/sources/fetch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }), signal: controller.signal });
          const data = (await res.json().catch(() => ({}))) as { name?: string; text?: string; error?: string };
          if (!res.ok || !data.text) throw new Error(data.error ?? `Brain could not read ${url}. If the chat is private, paste its text or a screenshot instead.`);
          return { name: data.name ?? url, text: data.text };
        }),
      );
      const res = await fetch('/api/sessions/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          text: said,
          documents: [...pages, ...ready.filter((f) => f.kind === 'text').map((f) => ({ name: f.name, text: f.text ?? '' }))],
          images: ready.filter((f) => f.image).map((f) => ({ mime: f.image!.mime, data: f.image!.data })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Read & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Brain answered ${res.status}.`);
      setPreview(data);
    } catch (e) {
      if (!controller.signal.aborted) setProblem((e as Error).message || 'That did not work. Check that Brain is still running.');
    } finally {
      if (reading.current === controller) reading.current = null;
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setBusy('apply');
    try {
      const reply = await api.pasteApply(JSON.stringify(preview.payload));
      close();
      await useApp.getState().loadGraph();
      useApp.getState().showToast(reply.label, { undoId: reply.undoId });
      useApp.getState().select(reply.diff.topicId, { fly: true });
    } catch (e) {
      setProblem(e instanceof EditRefused ? e.message : 'That did not work. Check that Brain is still running.');
    } finally {
      setBusy(null);
    }
  };

  const p = preview?.payload;
  // The level the result leaves: one marked too little to tell (untested) changes none.
  const after = p && preview ? (p.untested ? preview.levelBefore : p.levelAfter) : 0;
  const facts = p
    ? [
        p.minutes > 0 ? `${p.minutes} min` : null,
        p.struggles.length > 0 ? `${p.struggles.length} ${p.struggles.length === 1 ? 'struggle' : 'struggles'}` : null,
        p.misconceptions.length > 0 ? `${p.misconceptions.length} ${p.misconceptions.length === 1 ? 'misconception' : 'misconceptions'}` : null,
        p.prereqCalibrations.length > 0 ? `${p.prereqCalibrations.length} prerequisite ${p.prereqCalibrations.length === 1 ? 'level' : 'levels'} checked` : null,
        p.newTopics.length > 0 ? `${p.newTopics.length} new ${p.newTopics.length === 1 ? 'topic' : 'topics'}` : null,
        p.inbox.length > 0 ? `${p.inbox.length} for your inbox` : null,
      ].filter(Boolean)
    : [];

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="dialog dialog-wide paste-dialog"
        role="dialog"
        aria-label="Add a session result"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview) void apply();
          else if (canRead) void read();
        }}
        onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
      >
        <h2>Add a session result</h2>
        <div className="sourcebox" onPaste={onPaste} onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
          <textarea
            value={text}
            onChange={(e) => edited(e.target.value)}
            rows={6}
            autoFocus
            spellCheck={false}
            aria-label="What the other AI said"
            placeholder={dictation.listening ? 'Listening…' : 'Paste the chat, its link or a screenshot'}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="sourcebox-tools">
            <MicButton dictation={dictation} disabled={busy !== null} />
            <IconButton name="attach" label="Attach a screenshot or an exported chat (or paste, or drop it)" onClick={() => picker.current?.click()} disabled={busy !== null} />
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              accept={`${DOCUMENT_ACCEPT},.json,${IMAGE_TYPES.join(',')}`}
              onChange={(e) => {
                if (e.target.files?.length) void add(e.target.files);
                e.target.value = '';
              }}
              data-testid="paste-attach"
            />
          </div>
          {files.length > 0 && (
            <ul className="attachments" aria-label="Attached">
              {files.map((f) => (
                <li key={f.id} data-status={f.status}>
                  {f.image && <img className="attachment-thumb" src={f.image.url} alt="" />}
                  <span className="attachment-name">{f.name}</span>
                  <span className="mono attachment-note">{f.status === 'reading' ? 'reading…' : f.status === 'failed' ? f.error : sizeNote(f)}</span>
                  <IconButton name="close" label={`Remove ${f.name}`} size={12} onClick={() => remove(f.id)} />
                </li>
              ))}
            </ul>
          )}
        </div>
        {preview && p && (
          <div className="paste-preview" aria-live="polite">
            <p className="paste-title" title={preview.by === 'model' ? 'Read by your AI: check it before you apply' : undefined}>
              {preview.title}
            </p>
            {/* The level change in the level marks, with the words beside them; a result marked too little to tell changes no level. */}
            <p className="paste-change">
              <LevelMark level={preview.levelBefore} size={14} />
              {preview.levelBefore !== after && (
                <>
                  <span aria-hidden="true">→</span>
                  <LevelMark level={after} size={14} />
                </>
              )}
              <span>{preview.levelBefore === after ? `Stays at ${levelLabel(after)}` : `${levelLabel(preview.levelBefore)} → ${levelLabel(after)}`}</span>
            </p>
            {facts.length > 0 && <p className="paste-facts">{facts.join(' · ')}</p>}
            {p.summary && (
              <p className="paste-summary">
                <MathText text={p.summary} />
              </p>
            )}
          </div>
        )}
        {problem && <p className="dialog-note dialog-problem">{problem}</p>}
        <div className="dialog-actions">
          <button type="button" className="text-button" onClick={close}>
            Cancel
          </button>
          {preview ? (
            <button type="submit" className="btn btn-primary" disabled={busy !== null}>
              {busy === 'apply' ? 'Applying…' : 'Apply'}
            </button>
          ) : (
            <button type="submit" className="btn btn-primary" disabled={!canRead}>
              {busy === 'read' ? 'Reading…' : 'Read'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
