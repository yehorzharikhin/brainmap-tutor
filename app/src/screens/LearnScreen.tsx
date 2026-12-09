import { fuzzyScore } from '@brain/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MicButton } from '../components/MicButton';
import { useDictation } from '../lib/dictation';
import { Materials } from '../components/Materials';
import { RichText } from '../components/RichText';
import { Icon, IconButton } from '../components/Icon';
import { LevelMark } from '../components/LevelMark';
import { api } from '../lib/api';
import { LEVEL_NAMES } from '../lib/format';
import { sessionIn, TOOL_WORDS, useLearn, type ModeId, type ThreadMessage, type ThreadSummary, type TurnAttachment } from '../lib/learn';
import { DOCUMENT_ACCEPT, fetchPage, IMAGE_TYPES, isImage, LONG_PASTE, MAX_FILES, MAX_TYPED, readDocument, readImage, sizeNote } from '../lib/files';
import { UploadMenu } from '../components/UploadMenu';
import { MenuButton } from '../components/Menu';
import { FileList, FileView, useTopicFiles } from '../components/NoteFiles';
import { saveBlob, type TopicFile } from '../lib/upload';
import { ASIDE_MIN, asideLayout, keepWidth, savedWidth } from '../lib/aside';
import { useApp } from '../lib/store';
import { useMapEdit } from '../lib/mapedit';
import { useVerdicts } from '../lib/visuals';
import { useActivityTracker } from '../lib/activity';
import { VisualVerdict } from '../visuals/Verdict';
import { useLearners } from '../lib/learners';
import { copyDiagnostics } from '../lib/help';
import { goalOf, useWalk, walkProgress } from '../lib/walk';
import { ExamBar, ExamList } from '../components/ExamPrep';
import { WalkDots } from '../components/WalkDots';

/** A time as people say it: the hour today, "Yesterday", the weekday this week, else the date. */
const when = (iso: string) => {
  const d = new Date(iso);
  const days = Math.round((new Date(new Date().toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days <= 0) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** A failure that tells the learner what to do, where the step's name with "failed" would not. */
const FAILED_WORDS: Record<string, string> = { record_session: 'this result was not saved: End session tries again' };

/** Housekeeping the learner need not read about (S-210): said only when it failed. */
function ToolLine({ tools }: { tools: { name: string; ok?: boolean; phase?: string }[] }) {
  // S-317: what went right shows where it lands (the steps, a toast with Undo); only a failure is said here, and
  // only one that stood (a result saved at the second try is saved).
  const done = tools.filter((t, i) => t.phase !== 'start' && t.ok === false && !(t.name === 'record_session' && tools.some((later, j) => j > i && later.name === t.name && later.phase !== 'start')));
  if (!done.length) return null;
  return (
    <p className="msg-tools mono">
      {done.map((t, i) => (
        <span key={i} data-failed>
          {FAILED_WORDS[t.name] ?? `${TOOL_WORDS[t.name] ?? t.name.replace(/_/g, ' ')} failed`}
        </span>
      ))}
    </p>
  );
}

/** What a sent message carried: images as thumbnails, documents as a line each. */
function SentFiles({ files }: { files: { kind: 'text' | 'image'; name: string; chars?: number; file?: string; url?: string }[] }) {
  return (
    <ul className="msg-files" aria-label="Attached">
      {files.map((f, i) =>
        f.kind === 'image' && (f.file || f.url) ? (
          <li key={i} className="msg-file-image">
            <a href={f.url ?? `/api/attachments/${f.file}`} target="_blank" rel="noreferrer" title={f.name}>
              <img src={f.url ?? `/api/attachments/${f.file}`} alt={f.name} />
            </a>
          </li>
        ) : (
          <li key={i} className="msg-file">
            <span className="attachment-name">{f.name}</span>
            <span className="mono attachment-note">{sizeNote(f)}</span>
          </li>
        ),
      )}
    </ul>
  );
}

/**
 * Topics from chat (S-72, S-152): the reply leaned on topics the map does not
 * have. A small chip under it, like an attachment; a click opens Add with the
 * names filled in, so the learner can add a word of context before drafting.
 * The same name is not offered twice (the server remembers).
 */
function OffMapChip({ names, topicId }: { names: string[]; topicId: string }) {
  return (
    <p className="msg-chips">
      <button className="msg-chip" title="Not on your map yet. Opens Add with this filled in" onClick={() => useMapEdit.getState().openFromChat(names, topicId)}>
        <Icon name="plus" size={11} />
        {names.join(' · ')}
      </button>
    </p>
  );
}

/** S-75: after a skip, the tutor names where to go instead; one click opens that topic. */
function NextChip({ next }: { next: { topicId: string; title: string } }) {
  return (
    <p className="msg-chips">
      <button className="msg-chip" title="Continue there" onClick={() => useApp.getState().learnTopic(next.topicId)}>
        <Icon name="chevron" size={11} />
        {next.title}
      </button>
    </p>
  );
}

/** Developer mode (S-77): what this turn cost, by kind of token, and how long it took. */
function DevMeter({ meta }: { meta: ThreadMessage['meta'] }) {
  const dev = useLearners((s) => s.state?.dev);
  const u = meta.usage;
  if (!dev || !u) return null;
  const fresh = u.input + u.cacheWrite;
  return (
    <p className="msg-tools mono" title="Developer mode: tokens this turn">
      <span>{tokens(fresh + u.cacheRead + u.output)} total</span>
      <span>{tokens(fresh)} new</span>
      <span>{tokens(u.cacheRead)} cached</span>
      <span>{tokens(u.output)} out</span>
      {meta.model && <span>{meta.model}</span>}
      <span>{(u.ms / 1000).toFixed(1)} s</span>
      {meta.costUsd != null && <span>${meta.costUsd.toFixed(3)}</span>}
    </p>
  );
}

/** The reply still being written: the same bubble as the stored one, so what the learner did in its visuals stays when it settles (S-246). */
function TutorBubble({ text, tools, live, children, foot }: { text: string; tools: Parameters<typeof ToolLine>[0]['tools']; live?: boolean; children?: ReactNode; foot?: Parameters<typeof RichText>[0]['visualFoot'] }) {
  return (
    <div className="msg msg-tutor" aria-live={live ? 'polite' : undefined} data-live={live || undefined}>
      {/* A stored reply with no text (stopped before its first word, an empty answer) shows its error line, not a wait. */}
      {text ? <RichText text={text} visualFoot={foot} /> : live ? <p className="msg-wait mono">{tools.some((t) => t.phase === 'start') ? 'Reading your map…' : 'Thinking…'}</p> : null}
      <ToolLine tools={tools} />
      {children}
    </div>
  );
}

type LiveReply = { text: string; tools: Parameters<typeof ToolLine>[0]['tools'] };

function Message({ message, threadId, topicId }: { message: ThreadMessage | LiveReply; threadId?: string; topicId?: string }) {
  if (!('id' in message)) return <TutorBubble text={message.text} tools={message.tools} live />;
  if (message.role === 'event') {
    return (
      // S-210: where a session began is a quiet line with its time; what it was for is in the tooltip. A stop says
      // so in the line itself, as a fresh start does: the answers above it were not saved, and End is gone.
      <div className="msg-event" role="separator" title={message.content}>
        <span>{message.meta.stopped ? `${message.content} · ${when(message.createdAt)}` : when(message.createdAt)}</span>
      </div>
    );
  }
  if (message.role === 'user') {
    const attached = message.meta.attachments ?? [];
    const typed = attached.length ? (message.meta.text ?? '') : message.content;
    return (
      <div className="msg msg-user">
        <p className="msg-who mono">You</p>
        {typed && <p className="msg-user-text">{typed}</p>}
        {attached.length > 0 && <SentFiles files={attached} />}
      </div>
    );
  }
  return (
    <TutorBubble text={message.content} tools={message.meta.tools ?? []} foot={(spec, i) => <VisualVerdict kind={spec.kind} vkey={`${message.id}:${i}`} topicId={topicId} threadId={threadId} />}>
      {message.meta.offMap?.length && topicId ? <OffMapChip names={message.meta.offMap} topicId={topicId} /> : null}
      {message.meta.next && <NextChip next={message.meta.next} />}
      {message.meta.error && <p className="msg-error">{message.meta.error}</p>}
      <DevMeter meta={message.meta} />
    </TutorBubble>
  );
}

interface LearnFile {
  id: number;
  name: string;
  kind: 'text' | 'image';
  status: 'reading' | 'ready' | 'failed';
  text?: string;
  chars?: number;
  pages?: number;
  truncated?: boolean;
  mime?: string;
  data?: string;
  url?: string;
  error?: string;
}

let learnFileIds = 0;

/** Files, images and long pastes waiting to go with the next message (S-63). */
function useLearnFiles() {
  const [files, setFiles] = useState<LearnFile[]>([]);
  const update = (id: number, patch: Partial<LearnFile>) => setFiles((all) => all.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const add = (list: Iterable<File>) => {
    // One message takes six: a seventh was refused only once Send had emptied the field and the files.
    let taken = files.filter((f) => f.status !== 'failed').length;
    for (const file of list) {
      const id = ++learnFileIds;
      const kind = isImage(file) ? 'image' : 'text';
      const name = file.name || (kind === 'image' ? 'Pasted image' : 'File');
      if (++taken > MAX_FILES) {
        setFiles((all) => [...all, { id, name, kind, status: 'failed', error: `one message takes ${MAX_FILES} files` }]);
        continue;
      }
      setFiles((all) => [...all, { id, name, kind, status: 'reading' }]);
      const read = kind === 'image' ? readImage(file).then((img) => ({ mime: img.mime, data: img.data, url: img.url })) : readDocument(file);
      read.then((out) => update(id, { status: 'ready', ...out })).catch((e: Error) => update(id, { status: 'failed', error: e.message }));
    }
  };
  const addText = (name: string, text: string) => setFiles((all) => [...all, { id: ++learnFileIds, name, kind: 'text', status: 'ready', text, chars: text.length }]);
  const remove = (id: number) =>
    setFiles((all) => {
      const gone = all.find((f) => f.id === id);
      if (gone?.url) URL.revokeObjectURL(gone.url);
      return all.filter((f) => f.id !== id);
    });
  const ready = files.filter((f) => f.status === 'ready');
  const toSend = (): TurnAttachment[] =>
    ready.map((f) => (f.kind === 'image' ? { kind: 'image', name: f.name, mime: f.mime!, data: f.data! } : { kind: 'text', name: f.name, text: f.text! }));
  return { files, add, addText, remove, ready, reading: files.some((f) => f.status === 'reading'), toSend, clear: () => setFiles([]) };
}

function Composer({ disabled, inSession, running }: { disabled: boolean; inSession: boolean; running: boolean }) {
  const [text, setText] = useState('');
  const [over, setOver] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(text, setText);
  const listening = dictation.listening;
  const files = useLearnFiles();
  const turn = useLearn((s) => s.turn);
  const stop = useLearn((s) => s.stop);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const send = async () => {
    if (disabled || running || files.reading) return;
    let value = (await dictation.settle()).trim();
    const attachments = files.toSend();
    if (!value && !attachments.length) return;
    // Text past what a message takes (dropped in, not pasted) goes as a document, as a long paste does.
    if (value.length > MAX_TYPED && attachments.length < MAX_FILES) {
      attachments.push({ kind: 'text', name: 'Your message', text: value });
      value = '';
    }
    setText('');
    files.clear();
    void turn({ text: value || undefined, ...(attachments.length ? { attachments } : {}) });
  };

  // S-153: code goes in a fence, so it reaches the tutor as written and shows highlighted.
  const insertCode = () => {
    const el = area.current;
    if (!el) return;
    const picked = text.slice(el.selectionStart, el.selectionEnd);
    const before = text.slice(0, el.selectionStart);
    const open = `${before && !before.endsWith('\n') ? '\n' : ''}\`\`\`\n`;
    setText(`${before}${open}${picked}\n\`\`\`${text.slice(el.selectionEnd)}`);
    const at = before.length + open.length + picked.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at, at);
    });
  };
  const inFence = (upTo: number) => (text.slice(0, upTo).match(/```/g)?.length ?? 0) % 2 === 1;

  const canSend = !disabled && !dictation.busy && !files.reading && (Boolean(text.trim()) || files.ready.length > 0 || dictation.listening);

  return (
    <div
      className="composer"
      data-drop={over || undefined}
      onDragOver={(e) => {
        if (disabled || ![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setOver(false)}
      onDrop={(e) => {
        if (disabled || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        files.add(e.dataTransfer.files);
      }}
    >
      {files.files.length > 0 && (
        <ul className="attachments composer-files" aria-label="Attached to your next message">
          {files.files.map((f) => (
            <li key={f.id} data-status={f.status} data-kind={f.kind}>
              {f.kind === 'image' && f.url && <img className="attachment-thumb" src={f.url} alt="" />}
              <span className="attachment-name">{f.name}</span>
              <span className="mono attachment-note">{f.status === 'reading' ? 'reading…' : f.status === 'failed' ? f.error : sizeNote(f)}</span>
              <button className="text-button" onClick={() => files.remove(f.id)} aria-label={`Remove ${f.name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={area}
        value={text}
        rows={1}
        placeholder={disabled ? 'Connect a model in Settings first' : listening ? 'Listening…' : inSession ? 'Answer, ask, or say what is unclear' : 'Ask anything, or start a session above'}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (pasted.length) {
            e.preventDefault();
            files.add(pasted);
            return;
          }
          const plain = e.clipboardData.getData('text/plain');
          // A long paste goes along as a document, so the field stays readable.
          if (plain.length > LONG_PASTE) {
            e.preventDefault();
            files.addText(`Pasted text (${plain.trim().split(/\s+/).slice(0, 4).join(' ').slice(0, 60)}…)`, plain);
          }
        }}
        onKeyDown={(e) => {
          const el = e.currentTarget;
          // Inside a code fence, Enter is a new line and Tab indents; outside, Enter sends.
          if (inFence(el.selectionStart)) {
            if (e.key === 'Tab') {
              e.preventDefault();
              const at = el.selectionStart;
              setText(`${text.slice(0, at)}  ${text.slice(el.selectionEnd)}`);
              requestAnimationFrame(() => el.setSelectionRange(at + 2, at + 2));
            }
            if (e.key === 'Enter' && !(e.metaKey || e.ctrlKey)) return;
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        aria-label="Your message"
      />
      <div className="composer-actions">
        <MicButton dictation={dictation} disabled={disabled} />
        {/* S-227: one upload button; its menu asks what kind, then the picker takes only that (or a link's address). */}
        <UploadMenu
          label="Attach a file, a picture or a link (or drop or paste one)"
          accept={`${DOCUMENT_ACCEPT},${IMAGE_TYPES.join(',')}`}
          inputTestId="learn-attach"
          side="above"
          disabled={disabled}
          onFiles={(chosen) => files.add(chosen)}
          onLink={async (url) => {
            const page = await fetchPage(url);
            files.addText(page.name || url, page.text);
          }}
        />
        <IconButton name="code" label="Insert code" onClick={insertCode} disabled={disabled} />
        {running ? (
          <button className="text-button" onClick={stop}>
            Stop
          </button>
        ) : (
          // S-240: Send is always the accent, as the owner asked (before a session it stands beside the starters' button).
          // S-304: with nothing to send it is an outline, as every filled button that cannot be pressed yet (extra.css).
          <button className="btn btn-primary" onClick={() => void send()} disabled={!canSend}>
            Send
          </button>
        )}
      </div>
    </div>
  );
}

/** The topic between what it builds on (above) and what it opens (below), each lit by level. */
function MiniMap({ topicId, onClose }: { topicId: string; onClose(): void }) {
  const graph = useApp((s) => s.graph);
  const select = useApp((s) => s.select);
  const data = useMemo(() => {
    if (!graph) return null;
    const title = new Map(graph.topics.map((t) => [t.id, t.title]));
    const prereqs = [...new Set(graph.edges.filter((e) => e.type === 'prereq' && e.to === topicId).map((e) => e.from))];
    const unlocks = [...new Set(graph.edges.filter((e) => e.type === 'prereq' && e.from === topicId).map((e) => e.to))];
    const level = (id: string) => graph.mastery[id]?.level ?? 0;
    return { title, prereqs, unlocks, level };
  }, [graph, topicId]);
  if (!data) return null;
  const row = (id: string) => (
    <li key={id}>
      <button className="mm-row" onClick={() => select(id, { fly: true })} title={`${data.title.get(id) ?? id}: ${LEVEL_NAMES[data.level(id)]}. Show on the map`}>
        <LevelMark level={data.level(id)} size={14} label={false} />
        <span>{data.title.get(id) ?? id}</span>
      </button>
    </li>
  );
  const more = (n: number) => (n > 5 ? <li className="mm-more mono">and {n - 5} more</li> : null);
  return (
    <section className="learn-aside-block" aria-label="Where you are">
      <h2 className="learn-aside-h">
        Where you are
        <IconButton name="panel" size={14} label="Hide this panel" onClick={onClose} />
      </h2>
      <div className="mm">
        {data.prereqs.length > 0 && (
          <>
            <p className="mm-label mono">Builds on</p>
            <ul>
              {data.prereqs.slice(0, 5).map(row)}
              {more(data.prereqs.length)}
            </ul>
          </>
        )}
        <p className="mm-here">
          <LevelMark level={data.level(topicId)} size={14} label={false} />
          {data.title.get(topicId) ?? topicId}
        </p>
        {data.unlocks.length > 0 && (
          <>
            <p className="mm-label mono">Leads to</p>
            <ul>
              {data.unlocks.slice(0, 5).map(row)}
              {more(data.unlocks.length)}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function Notes({ topicId, version, title, wide, onWide }: { topicId: string; version: number; title: string; wide: boolean; onWide(): void }) {
  const [note, setNote] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [viewing, setViewing] = useState<TopicFile | null>(null);
  const files = useTopicFiles(topicId);
  useEffect(() => setViewing(null), [topicId]);
  useEffect(() => {
    let alive = true;
    void fetch(`/api/topics/${encodeURIComponent(topicId)}/note`)
      .then((r) => r.json())
      .then((d: { note: { body: string } | null }) => alive && setNote(d.note?.body ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topicId, version]);
  // S-154: the note as a Markdown file, or through the browser's print dialog as a PDF (S-228: one download menu).
  const save = (format: string) => {
    if (!note) return;
    if (format === 'md') return saveBlob(new Blob([`# ${title}\n\n${note.trim()}\n`], { type: 'text/markdown' }), `${topicId}.md`);
    document.body.dataset.print = 'note';
    const done = () => {
      delete document.body.dataset.print;
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
  };
  return (
    <section
      className="learn-aside-block learn-notes"
      aria-label="Notes"
      data-drop={over || undefined}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        files.add(e.dataTransfer.files);
      }}
    >
      <div className="learn-aside-h learn-notes-head">
        <h2 className="learn-notes-h">Notes</h2>
        <span className="learn-notes-acts">
          <UploadMenu label="Add a file or a link to this topic (or drop one here)" size={14} inputTestId="notes-upload" onFiles={files.add} onLink={files.addLink} />
          {note && <MenuButton icon="download" size={14} label="Save the notes" items={[{ id: 'md', label: 'Markdown' }, { id: 'pdf', label: 'PDF' }]} onSelect={save} />}
          <IconButton name={wide ? 'collapse' : 'expand'} size={14} label={wide ? 'Back to the usual width (Esc)' : 'Widen the panel'} onClick={onWide} />
        </span>
      </div>
      {viewing ? (
        <FileView file={viewing} onClose={() => setViewing(null)} />
      ) : (
        <>
          {note ? (
            <div className="learn-note-print">
              <h1 className="learn-note-title">{title}</h1>
              <RichText text={note} className="learn-note" />
            </div>
          ) : (
            <p className="learn-aside-note">Notes appear here after a session. Drop files to add your own.</p>
          )}
          <FileList files={files.files} uploads={files.uploads} onOpen={setViewing} onRemove={files.remove} onDismiss={files.dismiss} />
        </>
      )}
    </section>
  );
}

function Usage() {
  const ai = useLearn((s) => s.ai);
  const last = useLearn((s) => s.lastTurn);
  if (!ai) return null;
  const { today, budget } = ai.usage;
  const sub = Boolean(ai.providers.find((p) => p.id === ai.active)?.setup);
  return (
    <section className="learn-aside-block" aria-label="Usage">
      <h2 className="learn-aside-h">Usage today</h2>
      <p className="mono learn-usage">
        {tokens(today.tokens)} tokens{budget ? ` of ${tokens(budget)}` : ''}
        {today.costUsd > 0 ? ` · $${today.costUsd.toFixed(2)}${sub ? ' API-equivalent' : ''}` : ''}
      </p>
      {budget > 0 && (
        <div className="learn-meter" aria-hidden="true">
          <i style={{ width: `${Math.min(100, (today.tokens / budget) * 100)}%` }} data-over={today.tokens >= budget || undefined} />
        </div>
      )}
      {last && <p className="learn-aside-note mono">Last reply: {tokens(last.tokens)} tokens</p>}
    </section>
  );
}

const MODES: { id: ModeId; label: string; means: string }[] = [
  { id: 'review', label: 'Review', means: 'Test what I remember; no teaching first.' },
  { id: 'practice', label: 'Practice', means: 'Problems at my level, with feedback.' },
  { id: 'quiz', label: 'Quiz', means: 'Test only, to see my level.' },
];

/**
 * Session starters for this topic: one filled button, and the other ways as
 * words on one line (what each means is its tooltip). Relearning and
 * lowering a level are not ways to start; they wait behind More.
 */
function Starters({ topicId, level, onStart, onLower, warning }: { topicId: string; level: number; onStart(mode: ModeId, target?: number): void; onLower(): void; warning: string | null }) {
  const [more, setMore] = useState(false);
  const next = Math.min(3, level + 1);
  const primary: ModeId = level >= 3 ? 'practice' : 'learn';
  // /jury (Phase 9, option 4b): what the next level means for this topic, under the ways to start, quietly.
  const [goal, setGoal] = useState<{ id: string; objectives: string[] } | null>(null);
  useEffect(() => {
    if (primary !== 'learn') return;
    let alive = true;
    void api
      .topic(topicId)
      .then((view) => alive && setGoal({ id: topicId, objectives: view.topic.levels?.[next - 1]?.objectives ?? [] }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topicId, next, primary]);
  const objectives = goal?.id === topicId ? goal.objectives.slice(0, 4) : [];
  return (
    <div className="starters">
      {warning && <p className="starters-warning">{warning}</p>}
      <button className="btn btn-primary btn-large" onClick={() => onStart(primary, primary === 'learn' ? next : undefined)}>
        {primary === 'learn' ? `Learn to ${LEVEL_NAMES[next]}` : 'Practice'}
      </button>
      <div className="starters-row">
        {MODES.filter((m) => m.id !== primary && (level > 0 || m.id === 'quiz')).map((m) => (
          <button key={m.id} className="text-button" title={m.means} onClick={() => onStart(m.id)}>
            {m.label}
          </button>
        ))}
        {level > 0 && (
          <button className="text-button" aria-expanded={more} onClick={() => setMore(!more)}>
            More
          </button>
        )}
      </div>
      {more && level > 0 && (
        <div className="starters-row" role="group" aria-label="Relearn from">
          <span className="starters-note">Relearn from</span>
          {[1, 2, 3]
            .filter((l) => l <= Math.max(1, level))
            .map((l) => (
              <button key={l} className="text-button" title="I have forgotten; teach it again from this level" onClick={() => onStart('relearn', l)}>
                {LEVEL_NAMES[l]}
              </button>
            ))}
          <button className="text-button" title={`I have forgotten; count it as ${LEVEL_NAMES[level - 1]} for now`} onClick={onLower}>
            Lower my level
          </button>
        </div>
      )}
      {objectives.length > 0 && (
        <section className="starters-goal" aria-label={`What ${LEVEL_NAMES[next]} means here`}>
          <h2 className="starters-goal-h">{LEVEL_NAMES[next]} means you can</h2>
          <ul>
            {objectives.map((o) => (
              <li key={o}>{o}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** S-142, S-143: the walk in progress: where you are in it, and Next. */
function WalkBar({ topicId }: { topicId: string | null }) {
  const walk = useWalk((s) => s.walk);
  const missing = useWalk((s) => s.missing);
  const graph = useApp((s) => s.graph);
  // S-194: a topic outside the walk is its own context; the walk waits on Today.
  // S-210: an exam has its own bar (a lasting workspace); this one is for a wish.
  if (!walk || walk.kind === 'exam' || (topicId && !walk.topicIds.includes(topicId))) return null;
  const p = walkProgress(walk, graph);
  const title = (id: string) => graph?.topics.find((t) => t.id === id)?.title ?? id;
  return (
    <div className="walk" role="group" aria-label={walk.title}>
      <span className="walk-title">{walk.title}</span>
      <WalkDots label={`${p.done} of ${p.total} done`} here={topicId}>
        {p.topicIds.map((id) => (
          <li key={id}>
            <button data-here={id === topicId || undefined} data-done={p.isDone(id) || undefined} title={`${title(id)}: ${p.isDone(id) ? 'done' : `to ${LEVEL_NAMES[goalOf(walk, id)]}`}`} aria-label={`${title(id)}${p.isDone(id) ? ', done' : ''}`} aria-current={id === topicId ? 'step' : undefined} onClick={() => useApp.getState().learnTopic(id)} />
          </li>
        ))}
      </WalkDots>
      <span className="mono walk-count" title="Topics done, out of all">
        {p.done}/{p.total} done
      </span>
      {missing.map((name) => (
        <button key={name} className="msg-chip" title="Not on your map yet. Opens Add with this filled in" onClick={() => useMapEdit.getState().openFromChat([name], topicId ?? undefined)}>
          <Icon name="plus" size={11} />
          {name}
        </button>
      ))}
      <button className="text-button walk-next" title="Go on to the next topic that is not done yet; a session with answers is saved first" onClick={() => void useWalk.getState().next(topicId)}>
        Next topic
      </button>
      <button className="text-button walk-stop" title="Leave this walk; what you learned stays" onClick={() => useWalk.getState().stop()}>
        Stop
      </button>
    </div>
  );
}

/**
 * With no topic open (S-143, S-150, S-192, S-193): one box. Typing lists the
 * topics that match, typos forgiven; Enter opens the best one, or, for a goal
 * in words, has the tutor pick the topics. What the map lacks can be added.
 */
function LearnStart() {
  const navigate = useApp((s) => s.navigate);
  const graph = useApp((s) => s.graph);
  const learnTopic = useApp((s) => s.learnTopic);
  const planning = useWalk((s) => s.planning);
  const missing = useWalk((s) => s.missing);
  const [text, setText] = useState('');
  const [none, setNone] = useState(false);
  // S-208: said instead of typed.
  const dictation = useDictation(text, setText);
  const q = text.trim();
  const found = useMemo(() => {
    if (!graph || q.length < 2) return [];
    const clusters = new Map(graph.clusters.map((c) => [c.id, c.name]));
    return graph.topics
      .map((t) => ({ id: t.id, title: t.title, cluster: clusters.get(t.clusterId) ?? '', level: graph.mastery[t.id]?.level ?? 0, score: fuzzyScore(q, t.title, [clusters.get(t.clusterId) ?? '']) }))
      .filter((x) => x.score > 0.4)
      .sort((a, b) => b.score - a.score)
      // S-203: with a clear match on the list, the faint ones are not listed beside it ("bayes" no longer shows "bases").
      .filter((x, _i, all) => x.score >= (all[0]!.score >= 0.7 ? all[0]!.score * 0.78 : 0.4))
      .slice(0, 5);
  }, [graph, q]);
  // R2b: the session already open is one click away from here.
  const session = useApp((s) => s.session);
  const exact = found.some((f) => f.title.toLowerCase() === q.toLowerCase());
  // A short name with a strong match is a topic; anything else is a goal for the tutor.
  const goal = q.split(/\s+/).length > 3 || /\b(for|to|because|so)\b/i.test(q);
  const best = found[0] && found[0].score >= 0.7 && !goal ? found[0] : null;
  const add = (names: string[]) => useMapEdit.getState().openFromChat(names);
  return (
    <div className="learn-empty learn-start">
      <h1>What do you want to learn?</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (q.length < 2 || planning) return;
          if (best) return learnTopic(best.id);
          setNone(false);
          void useWalk
            .getState()
            .wish(q)
            .then((ok) => setNone(!ok));
        }}
      >
        <input
          autoFocus
          value={text}
          onChange={(e) => (setText(e.target.value), setNone(false))}
          placeholder="A topic, or a goal: Fourier analysis for my exam"
          aria-label="What you want to learn"
          disabled={planning}
        />
        {planning ? <span className="mono learn-start-busy">Finding the topics…</span> : <MicButton dictation={dictation} />}
      </form>
      {!planning && q.length >= 2 && (
        <ul className="learn-start-found" aria-label="Topics on your map">
          {found.map((f) => (
            <li key={f.id}>
              <button onClick={() => learnTopic(f.id)}>
                <LevelMark level={f.level} size={14} />
                <span>{f.title}</span>
                <span className="learn-start-where">{f.cluster}</span>
              </button>
            </li>
          ))}
          {!exact && q.length >= 3 && (
            <li>
              <button className="learn-start-add" onClick={() => add([q])} title="Your AI drafts it onto your map; you see it before it is kept">
                <Icon name="plus" size={14} />
                <span>Add “{q}” to my map</span>
              </button>
            </li>
          )}
        </ul>
      )}
      {none && !planning && (
        <p className="learn-start-none">
          Nothing on your map fits that yet.
          <button className="text-button" onClick={() => add(missing.length ? missing : [q])}>
            Add it
          </button>
        </p>
      )}
      {session && (
        <button className="text-button learn-start-continue" onClick={() => learnTopic(session.topicId)}>
          Continue {session.title}
        </button>
      )}
      {/* S-207: without a map yet, the same place builds one. */}
      <button className="text-button learn-start-map" onClick={() => navigate('graph')}>
        {graph && graph.topics.length === 0 ? 'Build your map' : 'Choose on the map'}
      </button>
    </div>
  );
}

/** The panel's edge: drag it (or use the arrow keys) to widen the panel to the left. */
function AsideGrip({ width, max, onResize, onDone }: { width: number; max: number; onResize(width: number): void; onDone(width: number): void }) {
  const drag = useRef<{ x: number; w: number; last: number } | null>(null);
  return (
    <div
      className="learn-aside-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel"
      aria-valuemin={ASIDE_MIN}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to widen the panel"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: width, last: width };
        document.body.dataset.resizing = 'col';
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.last = Math.min(max, Math.max(ASIDE_MIN, d.w + (d.x - e.clientX)));
        onResize(d.last);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        delete document.body.dataset.resizing;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        if (d) onDone(d.last);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const next = Math.min(max, Math.max(ASIDE_MIN, width + (e.key === 'ArrowLeft' ? 32 : -32)));
        onResize(next);
        onDone(next);
      }}
    />
  );
}

const savedPanel = (side: 'left' | 'right') => {
  try {
    // The older single switch ("Map and threads") counts for both.
    return (localStorage.getItem(`brain.learn.${side}`) ?? localStorage.getItem('brain.learn.panels')) === 'on';
  } catch {
    return false;
  }
};

/** S-320: the chats, findable by name or by what was said, under their course (or their domain), each group folding (the open chat's too). */
function ThreadList({ threads, topicId, onDelete }: { threads: ThreadSummary[]; topicId: string | null; onDelete(t: ThreadSummary): void }) {
  const graph = useApp((s) => s.graph);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<ThreadSummary[] | null>(null);
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('brain.learn.folded') ?? '[]') as string[];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    const q = query.trim();
    if (!q) return setFound(null);
    const timer = setTimeout(() => {
      fetch(`/api/threads?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? (r.json() as Promise<ThreadSummary[]>) : null))
        .then((list) => list && setFound(list))
        .catch(() => {});
    }, 180);
    return () => clearTimeout(timer);
  }, [query, threads]);
  const fold = (name: string) => {
    const next = folded.includes(name) ? folded.filter((x) => x !== name) : [...folded, name];
    setFolded(next);
    try {
      localStorage.setItem('brain.learn.folded', JSON.stringify(next));
    } catch {
      // Not kept in private mode.
    }
  };
  const groupOf = (id: string) => {
    const course = graph?.courses?.find((c) => c.topicIds.includes(id));
    if (course) return course.title;
    const cluster = graph?.clusters.find((c) => c.id === graph.topics.find((x) => x.id === id)?.clusterId);
    return graph?.domains.find((d) => d.id === cluster?.domainId)?.name ?? 'Other';
  };
  const list = found ?? threads;
  // Groups in the order of their newest chat; the list comes newest first.
  const groups = new Map<string, ThreadSummary[]>();
  for (const t of list) {
    const name = groupOf(t.topicId);
    groups.set(name, [...(groups.get(name) ?? []), t]);
  }
  const searching = found !== null;
  // Design review: headers over five chats were more than the chats; they come with a longer list.
  const headed = groups.size > 1 && threads.length > 6;
  const row = (t: ThreadSummary) => (
        <li key={t.id} className="thread-item">
          <button
            className="thread-row"
            aria-current={t.topicId === topicId ? 'true' : undefined}
            onClick={() => useApp.getState().learnTopic(t.topicId)}
            // S-233: the full name on hover only when it is cut short.
            onMouseEnter={(e) => {
              const name = e.currentTarget.querySelector<HTMLElement>('.thread-title');
              e.currentTarget.title = name && name.scrollWidth > name.clientWidth ? t.title : '';
            }}
          >
            <LevelMark level={t.level} size={13} />
            <span className="thread-title">{t.title}</span>
            <span className="thread-meta">{when(t.updatedAt)}</span>
          </button>
          <IconButton name="trash" size={13} className="row-act thread-delete" label={`Delete chat ${t.title}`} title="Delete this chat" onClick={() => onDelete(t)} />
        </li>
  );
  return (
    <>
      {threads.length > 1 && (
        <input className="thread-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" onKeyDown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), setQuery(''))} />
      )}
      {searching && list.length === 0 && <p className="learn-aside-note">No chat holds that.</p>}
      {[...groups].map(([name, items]) => {
        const shut = headed && !searching && folded.includes(name);
        return (
          <section key={name} className="thread-group" aria-label={headed ? name : undefined}>
            {headed && (
              <button className="thread-group-h" aria-expanded={!shut} onClick={() => fold(name)}>
                <Icon name="chevron" size={11} />
                <span>{name}</span>
                <span className="mono">{items.length}</span>
              </button>
            )}
            {!shut && <ul>{items.map(row)}</ul>}
          </section>
        );
      })}
    </>
  );
}

export function LearnScreen() {
  const topicId = useApp((s) => s.topicId);
  const graph = useApp((s) => s.graph);
  const edit = useApp((s) => s.edit);
  const navigate = useApp((s) => s.navigate);
  const { ai, threads, thread, live, error, budgetAsk } = useLearn();
  const { loadAi, loadThreads, open, turn, dismissBudget, freshStart } = useLearn.getState();
  // A reply this page did not send is still being written: an End that ran on after the page was reloaded or
  // closed. The chat is read again until it lands; meanwhile it is shown busy, with Stop.
  const elsewhere = Boolean(thread?.running) && !live;
  const busy = Boolean(live) || elsewhere;
  const scroller = useRef<HTMLDivElement>(null);
  const [noteVersion, setNoteVersion] = useState(0);

  useEffect(() => {
    void loadAi();
    void loadThreads();
  }, [loadAi, loadThreads]);

  useEffect(() => {
    if (topicId) void open(topicId);
  }, [topicId, open]);

  useEffect(() => {
    if (elsewhere) return useLearn.getState().followRunning();
  }, [elsewhere]);

  // Only time spent here, with the tab in view and the learner active, counts as session time (S-66).
  const openSession = useApp((s) => s.session);
  useActivityTracker(openSession && openSession.topicId === topicId ? openSession.id : null, Boolean(live));

  // Verdicts already given on this thread's visuals (A3).
  useEffect(() => {
    if (thread?.id) void useVerdicts.getState().load(thread.id);
  }, [thread?.id]);

  // A thread opens at the start of its latest reply (friction 16): a long explanation is read from its first line.
  // Where the view should rest: at the learner's message being answered, else at the start of the latest reply.
  const restAt = (el: HTMLDivElement): number => {
    const replies = el.querySelectorAll<HTMLElement>('.msg-tutor');
    const anchor = el.querySelector<HTMLElement>('.msg-user[data-live]') ?? el.querySelector<HTMLElement>('.msg-tutor[data-live]') ?? replies[replies.length - 1];
    const bottom = el.scrollHeight - el.clientHeight;
    return anchor ? Math.min(bottom, Math.max(0, anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 16)) : bottom;
  };
  useEffect(() => {
    const el = scroller.current;
    if (el) requestAnimationFrame(() => (el.scrollTop = restAt(el)));
  }, [thread?.id]);

  // Follow the reply as it streams, but never past its own first line; and not when the learner scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = restAt(el);
    if (target > el.scrollTop && target - el.scrollTop < el.clientHeight + 240) el.scrollTop = target;
  }, [live?.text, thread?.messages.length, live?.sent]);

  useEffect(() => {
    if (!live) setNoteVersion((v) => v + 1);
  }, [live]);

  const mastery = topicId ? graph?.mastery[topicId] : undefined;
  const level = mastery?.level ?? 0;
  const provider = ai?.providers.find((p) => p.id === ai.active);
  const dev = useLearners((s) => s.state?.dev === true);
  const all = thread?.messages ?? [];
  // S-320: a fresh start folds what came before it; the conversation on screen begins after its divider.
  const freshAt = all.findLastIndex((m) => m.role === 'event' && m.meta.fresh);
  const earlier = freshAt >= 0 ? all.slice(0, freshAt) : [];
  const visible = freshAt >= 0 ? all.slice(freshAt + 1) : all;
  const [showEarlier, setShowEarlier] = useState(false);
  useEffect(() => setShowEarlier(false), [thread?.id]);
  // S-246: the stored reply takes the key of the bubble it was streamed in, so React keeps that bubble and its visuals' state.
  const turnKey = useRef({ n: 0, on: false, known: new Set<number>(), settled: null as number | null });
  if (live && !turnKey.current.on) turnKey.current = { n: turnKey.current.n + 1, on: true, known: new Set(visible.map((m) => m.id)), settled: null };
  else if (!live && turnKey.current.on) {
    turnKey.current.on = false;
    turnKey.current.settled = [...visible].reverse().find((m) => m.role === 'assistant' && !turnKey.current.known.has(m.id))?.id ?? null;
  }
  const liveKey = `live-${turnKey.current.n}`;
  const started = visible.length > 0;
  const here = sessionIn(visible);
  const ended = here.saved;
  // A session that was ended elsewhere (the bar's stop, another tab) is over here too.
  const openHere = useApp((s) => s.session?.topicId === s.topicId);
  const inSession = started && !ended && (openHere || busy);
  // Closed without its result by a half-hour pause or another session: End still saves it while the learner's answers
  // stand in this conversation (a stop is final). Only End records, so without this such a session could no longer be
  // saved.
  const unsaved = here.unsaved;

  const start = (mode: ModeId, target?: number) => void turn({ mode, target });
  // S-150: each side panel closes and opens with its own button, like the panes of a chat app; the choice is remembered.
  const [left, setLeft] = useState(() => savedPanel('left'));
  const [right, setRight] = useState(() => savedPanel('right'));
  // S-228: the panel's width (remembered), widened to most of the screen on demand (Esc goes back).
  const [asideWant, setAsideWant] = useState(savedWidth);
  const [wide, setWide] = useState(false);
  const [viewport, setViewport] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const aside = asideLayout(wide ? viewport * 0.86 : asideWant, viewport, left);
  const rightOpen = right && Boolean(topicId);
  useEffect(() => {
    if (!wide) return;
    // On the document, after any open menu or dialog has had the key, before the app's own Esc.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      e.stopPropagation();
      setWide(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [wide]);
  useEffect(() => {
    if (!rightOpen) setWide(false);
  }, [rightOpen]);
  const toggle = (side: 'left' | 'right') => {
    const next = side === 'left' ? !left : !right;
    try {
      localStorage.setItem(`brain.learn.${side}`, next ? 'on' : 'off');
    } catch {
      // Not persisted in private mode.
    }
    (side === 'left' ? setLeft : setRight)(next);
    // S-304: on a phone both panels lie over the conversation, and two at once covered each other's switch: one at a time.
    if (next && window.innerWidth <= 640) (side === 'left' ? setRight : setLeft)(false);
  };
  // Warn before an expensive step: a session started near the end of today's budget.
  const usage = ai?.usage;
  const budgetWarning =
    usage && usage.budget > 0 && usage.today.tokens >= usage.budget * 0.8
      ? `${tokens(usage.today.tokens)} of today's ${tokens(usage.budget)} tokens used. A session takes about 30-60k.`
      : null;
  // After a pause the starters stand beside End: a new session would leave the answers above unsaved without a word.
  const startersWarning = [unsaved ? 'Your answers above are not saved yet. End session saves them; a new session starts without them.' : null, budgetWarning].filter(Boolean).join(' ') || null;

  // S-295: a chat goes at once, its messages only; Undo for a few seconds puts it back where it was.
  const deleteChat = async (chat: ThreadSummary) => {
    const app = useApp.getState();
    const wasOpen = chat.topicId === topicId;
    try {
      await useLearn.getState().removeThread(chat.id);
    } catch (e) {
      app.showToast((e as Error).message, { failed: true });
      return;
    }
    if (wasOpen && useApp.getState().topicId === chat.topicId) app.select(null);
    app.showToast('Chat deleted', {
      ms: 6000,
      at: 'threads',
      onUndo: () => {
        useApp.setState({ toast: null });
        void useLearn
          .getState()
          .restoreThread(chat.id)
          .then(() => {
            const now = useApp.getState();
            if (wasOpen && now.screen === 'learn' && now.topicId === null) now.learnTopic(chat.topicId);
          })
          .catch((e: Error) => useApp.getState().showToast(e.message, { failed: true }));
      },
    });
  };

  const title = thread?.title ?? graph?.topics.find((t) => t.id === topicId)?.title ?? topicId ?? '';
  const summary = graph?.topics.find((t) => t.id === topicId)?.summary?.trim();
  const steps = topicId ? graph?.steps?.[topicId] : undefined;
  const [levelOpen, setLevelOpen] = useState(false);
  useEffect(() => setLevelOpen(false), [topicId]);

  return (
    <main
      className="learn"
      data-left={left || undefined}
      data-right={rightOpen || undefined}
      data-aside-over={(rightOpen && aside.over) || undefined}
      style={{ '--aside-w': `${aside.width}px`, '--aside-col': `${aside.column}px` } as React.CSSProperties}
    >
      {/* On a phone a panel lies over the conversation: the strip left beside it is veiled, and a tap there closes the panel (S-307). */}
      <button type="button" className="learn-veil" aria-label="Close the panel" tabIndex={-1} hidden={!(left || rightOpen)} onClick={() => toggle(left ? 'left' : 'right')} />
      <nav className="learn-threads" aria-label="Chats" hidden={!left}>
        <h2 className="learn-aside-h">
          Chats
          <IconButton name="panel" size={14} label="Hide the chats" onClick={() => toggle('left')} />
        </h2>
        <ExamList topicId={topicId} />
        {threads.length === 0 && <p className="learn-aside-note">No chats yet.</p>}
        <ThreadList threads={threads} topicId={topicId} onDelete={(t) => void deleteChat(t)} />
      </nav>

      <section className="learn-main" aria-label="Conversation">
        {/* S-210: the panels' switches sit at the two edges, out of the way of the conversation. */}
        {!left && <IconButton name="panel" size={15} className="learn-edge learn-edge-left" label="Show the chats" onClick={() => toggle('left')} />}
        {topicId && !right && <IconButton name="panel" size={15} className="learn-edge learn-edge-right" label="Show where this topic sits and your notes" onClick={() => toggle('right')} />}
        {!topicId ? (
          <>
            <LearnStart />
          </>
        ) : (
          <>
            <header className="learn-head">
              <div>
                <h1>{title}</h1>
                {/* S-151: only the level you have and the way to the next one. */}
                <button className="learn-sub" aria-expanded={levelOpen} aria-label={`Level: ${LEVEL_NAMES[level]}. Change`} title="Your level. Click to change it" onClick={() => setLevelOpen(!levelOpen)}>
                  <LevelMark level={level} size={14} />
                  {LEVEL_NAMES[level]}
                  {/* S-321: the level reads as changeable, as on the topic card. */}
                  <span className="learn-sub-change" aria-hidden="true">
                    <Icon name="chevron" size={11} />
                  </span>
                  {level < 3 && (
                    <>
                      <i className="learn-sub-line" aria-hidden="true">
                        <b style={{ width: `${steps && steps.total ? Math.round((steps.done / steps.total) * 100) : 0}%` }} />
                      </i>
                      <span className="learn-sub-next">
                        {LEVEL_NAMES[inSession && thread?.targetLevel ? thread.targetLevel : level + 1]}
                        {steps && steps.total > 0 && (
                          <span className="mono">
                            {steps.done}/{steps.total}
                          </span>
                        )}
                      </span>
                    </>
                  )}
                </button>
                {/* S-304: before a session the page was mostly blank: what the topic is, in its one sentence. */}
                {!inSession && summary && <p className="learn-summary" title={summary}>{summary}</p>}
              </div>
              <IconButton name="map" size={15} label="Show on the map" onClick={() => useApp.getState().select(topicId, { fly: true })} />
              {(inSession || unsaved) && !busy && (
                <button className="text-button" onClick={() => void turn({ end: true })} title="Write up the session and save your level">
                  End session
                </button>
              )}
              {!inSession && !unsaved && !busy && visible.length > 0 && (
                <button className="text-button" onClick={() => void freshStart()} title="A new conversation on this topic; this one stays, folded">
                  Start fresh
                </button>
              )}
            </header>
            <WalkBar topicId={topicId} />
            <ExamBar topicId={topicId} />
            {levelOpen && (
              <div className="learn-level-choices level-choices" role="radiogroup" aria-label="Your level">
                {LEVEL_NAMES.map((name, i) => (
                  <button
                    key={name}
                    role="radio"
                    aria-checked={i === level}
                    className="level-choice"
                    onClick={() => {
                      setLevelOpen(false);
                      if (i !== level) void edit(() => api.setLevel(topicId, i));
                    }}
                  >
                    <LevelMark level={i} size={20} label={false} />
                    <span>{name}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="learn-scroll" ref={scroller}>
              <div className="learn-column">
                {earlier.length > 0 && (
                  <button className="learn-earlier" aria-expanded={showEarlier} onClick={() => setShowEarlier((v) => !v)}>
                    <Icon name="chevron" size={11} />
                    Earlier conversation
                  </button>
                )}
                {showEarlier && earlier.map((m) => <Message key={m.id} message={m} threadId={thread?.id} topicId={thread?.topicId} />)}
                {showEarlier && earlier.length > 0 && (
                  <div className="msg-event" role="separator" title="Fresh start">
                    <span>fresh start · {when(all[freshAt]!.createdAt)}</span>
                  </div>
                )}
                {[
                  ...visible.map((m) => <Message key={m.id === turnKey.current.settled ? liveKey : m.id} message={m} threadId={thread?.id} topicId={thread?.topicId} />),
                  live && live.label && !live.sent && !live.attached?.length && (
                    <div key="live-event" className="msg-event" role="separator" title={live.label}>
                      <span>now</span>
                    </div>
                  ),
                  live && (live.sent || live.attached?.length) && (
                    <div key="live-user" className="msg msg-user" data-live>
                      <p className="msg-who mono">You</p>
                      {live.sent && <p className="msg-user-text">{live.sent}</p>}
                      {live.attached?.length ? <SentFiles files={live.attached} /> : null}
                    </div>
                  ),
                  live && <Message key={liveKey} message={{ text: live.text, tools: live.tools }} />,
                  elsewhere && <Message key="elsewhere" message={{ text: '', tools: [] }} />,
                ]}
                {error && (
                  <p className="msg-error">
                    {error}
                    <button className="text-button" onClick={() => void copyDiagnostics()}>
                      Copy diagnostics
                    </button>
                  </p>
                )}
                {budgetAsk && (
                  <div className="learn-budget">
                    <p>
                      Today’s budget is used up: {tokens(budgetAsk.used)} of {tokens(budgetAsk.budget)} tokens.
                    </p>
                    <button className="text-button" onClick={() => void turn({ ...budgetAsk.input, confirm: true })}>
                      Send anyway
                    </button>
                    <button className="text-button" onClick={dismissBudget}>
                      Not now
                    </button>
                  </div>
                )}
                {!busy && !inSession && thread && (
                  <>
                    {!provider ? (
                      <div className="learn-empty learn-empty-inline">
                        <button className="btn btn-primary" onClick={() => navigate('connect')}>
                          Connect your AI
                        </button>
                      </div>
                    ) : (
                      <Starters topicId={topicId} level={level} onStart={start} onLower={() => void edit(() => api.setLevel(topicId, level - 1))} warning={startersWarning} />
                    )}
                  </>
                )}
              </div>
            </div>
            {/* After a pause the answers above still make a session End can save: the field says to go on, not to start one (S-332). */}
            <Composer disabled={!provider || !thread} inSession={inSession || unsaved} running={busy} />
          </>
        )}
      </section>

      {rightOpen && (
        <AsideGrip
          width={aside.width}
          max={aside.max}
          onResize={(w) => {
            setWide(false);
            setAsideWant(w);
          }}
          onDone={keepWidth}
        />
      )}
      <aside className="learn-aside" aria-label="Context" hidden={!rightOpen} data-over={(rightOpen && aside.over) || undefined} data-wide={wide || undefined}>
        {topicId && <MiniMap topicId={topicId} onClose={() => toggle('right')} />}
        {topicId && <Materials topicId={topicId} version={noteVersion} />}
        {topicId && <Notes topicId={topicId} version={noteVersion} title={title} wide={wide} onWide={() => setWide(!wide)} />}
        {dev && <Usage />}
      </aside>
    </main>
  );
}
