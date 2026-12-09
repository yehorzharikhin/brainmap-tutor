import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, type GraphView, type SheetOptions } from '../lib/api';
import { needsConnection } from '../lib/connect';
import { examName, examWhen, friendlyDate } from '../lib/dates';
import { useApp } from '../lib/store';
import { examOf, rememberIn, useWalk, walkProgress } from '../lib/walk';
import { Icon, IconButton } from './Icon';
import { RichText } from './RichText';
import { MenuButton } from './Menu';
import { fitWide, plainText, printSheet } from '../lib/sheet';
import { saveBlob, slug } from '../lib/upload';
import { WalkDots } from './WalkDots';
// S-227 to S-229: the panel, notes, files, menus and cheat sheet styles load with Learn, not with the first screen.
import '../styles/notes.css';

const readyIn = (graph: GraphView, ids: string[]) => ids.filter((id) => (graph.mastery[id]?.level ?? 0) >= 2).length;

/**
 * S-210: the exams being prepared for, at the top of Learn's list. Each is a
 * lasting workspace: opening one goes to where it was left. An exam that has
 * been sat and rated is struck through and sinks to the end.
 */
export function ExamList({ topicId }: { topicId: string | null }) {
  const graph = useApp((s) => s.graph);
  const walk = useWalk((s) => s.walk);
  if (!graph) return null;
  const exams = (graph.courses ?? []).flatMap((c) => c.exams.filter((e) => e.topicIds.length > 0).map((e) => ({ ...e, course: c.title })));
  if (exams.length === 0) return null;
  const open = walk?.examId && topicId && walkProgress(walk, graph).topicIds.includes(topicId) ? walk.examId : null;
  const sorted = [...exams].sort((a, b) => Number(Boolean(a.result)) - Number(Boolean(b.result)) || (a.date ?? '9999').localeCompare(b.date ?? '9999'));
  return (
    <>
      <h2 className="learn-aside-h exam-list-h">Exams</h2>
      <ul className="prep-list">
        {sorted.map((e) => (
          <li key={e.id}>
            <button className="thread-row exam-row" data-open={open === e.id || undefined} data-sat={Boolean(e.result) || undefined} onClick={() => useWalk.getState().openExam(e.id)} title={`${e.course}: ${e.title}${e.date ? `, ${friendlyDate(e.date)}` : ''}`}>
              <Icon name="cluster" size={13} />
              <span className="thread-title">{examName(e.course, e.title)}</span>
              <span className="thread-meta">{e.result ? e.result : `${readyIn(graph, e.topicIds)}/${e.topicIds.length}`}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * S-210: the bar of an exam's workspace, over the thread of each of its
 * topics: which exam and when, a dot per topic (a click goes there), how many
 * are ready, Previous and Next, and the cheat sheet. It has no Stop: the
 * workspace stays in the list.
 */
export function ExamBar({ topicId }: { topicId: string }) {
  const walk = useWalk((s) => s.walk);
  const graph = useApp((s) => s.graph);
  const [setup, setSetup] = useState(false);
  // S-229: the window, opened to write a new sheet (with these options) or to show the kept one.
  const [sheet, setSheet] = useState<{ write: Partial<SheetOptions> | null } | null>(null);
  const exam = examOf(walk, graph);
  const inExam = Boolean(walk && exam && walkProgress(walk, graph).topicIds.includes(topicId));
  useEffect(() => {
    if (inExam && exam) rememberIn(exam.id, topicId);
  }, [inExam, exam, topicId]);
  if (!walk || !exam || !graph || !inExam) return null;
  const p = walkProgress(walk, graph);
  const at = p.topicIds.indexOf(topicId);
  const title = (id: string) => graph.topics.find((t) => t.id === id)?.title ?? id;
  const name = examName(exam.course, exam.title);
  // S-226: studying for it goes weakest first, each topic as a review; Next is always the next weakest.
  const studying = walk.mode === 'review';
  return (
    <div className="walk exam-bar" role="group" aria-label={`${studying ? 'Studying for' : 'Preparing for'} ${name}`} data-studying={studying || undefined}>
      <span className="walk-title" title={`${exam.course}: ${exam.title}`}>
        {name}
      </span>
      {exam.date && <span className="exam-bar-when">{examWhen(exam.date)}</span>}
      <WalkDots label={`${p.done} of ${p.total} ${studying ? 'gone through' : 'ready'}`} here={topicId}>
        {p.topicIds.map((id) => (
          <li key={id}>
            <button data-here={id === topicId || undefined} data-done={p.isDone(id) || undefined} title={`${title(id)}${p.isDone(id) ? (studying ? ': gone through' : ': ready') : ''}`} aria-label={title(id)} onClick={() => useApp.getState().learnTopic(id)} />
          </li>
        ))}
      </WalkDots>
      <span className="mono walk-count" title={studying ? 'Topics gone through in this round, weakest first, out of all in this exam' : 'Topics at Solid or above, out of all in this exam'}>
        {p.done}/{p.total}
      </span>
      {/* Previous and Next: the two arrows beside the dots they move along. */}
      <span className="exam-bar-steps">
        <IconButton name="chevron" size={14} className="exam-bar-prev" disabled={at <= 0} label={at > 0 ? `Previous topic: ${title(p.topicIds[at - 1]!)}` : 'Previous topic'} onClick={() => useWalk.getState().step(topicId, -1)} />
        {studying ? (
          <IconButton name="chevron" size={14} label="Next topic: the next weakest" onClick={() => void useWalk.getState().next(topicId)} />
        ) : (
          <IconButton name="chevron" size={14} disabled={at >= p.topicIds.length - 1} label={at < p.topicIds.length - 1 ? `Next topic: ${title(p.topicIds[at + 1]!)}` : 'Next topic'} onClick={() => useWalk.getState().step(topicId, 1)} />
        )}
      </span>
      <span className="exam-bar-acts">
        <button className="text-button" aria-expanded={setup} onClick={() => setSetup(!setup)} title="What matters most for this exam on a page or a few, written from your notes">
          Cheat sheet
        </button>
      </span>
      {setup && (
        <SheetSetup
          examId={exam.id}
          onWrite={(options) => {
            setSetup(false);
            setSheet({ write: options });
          }}
          onOpen={() => {
            setSetup(false);
            setSheet({ write: null });
          }}
          onClose={() => setSetup(false)}
        />
      )}
      {sheet && <CheatSheet examId={exam.id} name={name} write={sheet.write} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** S-229: the sheets written in this visit, so the window reopens without asking again. */
const kept = new Map<string, { markdown: string; options: SheetOptions }>();

export const PAGE_CHOICES = [1, 2, 3, 4] as const;

/**
 * S-229: before writing, what the learner wants on the sheet (optional) and
 * how many printed pages it may fill. Write it opens the window; a sheet
 * already written opens as it is.
 */
export function SheetSetup({ examId, onWrite, onOpen, onClose, preview }: { examId: string; onWrite(options: SheetOptions): void; onOpen(): void; onClose(): void; preview?: { has: boolean; options: SheetOptions } }) {
  const [instructions, setInstructions] = useState(preview?.options.instructions ?? kept.get(examId)?.options.instructions ?? '');
  const [pages, setPages] = useState(preview?.options.pages ?? kept.get(examId)?.options.pages ?? 1);
  const [has, setHas] = useState(preview?.has ?? kept.has(examId));
  const box = useRef<HTMLDivElement>(null);
  // What the learner typed or picked before the saved options arrived stays: a slow load never overwrites it.
  const touched = useRef({ instructions: false, pages: false });
  useEffect(() => {
    if (preview) return;
    let alive = true;
    api
      .examNotes(examId)
      .then((n) => {
        if (!alive) return;
        // What was asked last time is the starting point, unless this visit has written one already.
        if (n.sheetOptions && !kept.has(examId)) {
          if (!touched.current.instructions) setInstructions(n.sheetOptions.instructions);
          if (!touched.current.pages) setPages(n.sheetOptions.pages);
        }
        if (n.cheatsheet) {
          setHas(true);
          if (!kept.has(examId)) kept.set(examId, { markdown: n.cheatsheet, options: n.sheetOptions ?? { instructions: '', pages: 1 } });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Read once when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);
  useEffect(() => {
    if (!preview) box.current?.querySelector('textarea')?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      className="sheet-setup"
      role="group"
      aria-label="Cheat sheet"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h3 className="sheet-setup-h">
        Cheat sheet
        <IconButton name="close" size={13} label="Close" onClick={onClose} />
      </h3>
      <label className="sheet-setup-field">
        <span>Extra instructions (optional)</span>
        <textarea value={instructions} rows={2} maxLength={800} placeholder="For example: focus on proofs; include the formulas from lecture 5" onChange={(e) => {
            touched.current.instructions = true;
            setInstructions(e.target.value);
          }} />
      </label>
      <div className="sheet-setup-row">
        <span className="sheet-setup-label" id={`sheet-pages-${examId}`}>
          Pages
        </span>
        <span className="sheet-pages" role="radiogroup" aria-labelledby={`sheet-pages-${examId}`}>
          {PAGE_CHOICES.map((n) => (
            <button key={n} type="button" role="radio" aria-checked={pages === n} className="sheet-page-choice mono" onClick={() => {
              touched.current.pages = true;
              setPages(n);
            }}>
              {n}
            </button>
          ))}
        </span>
        <span className="sheet-setup-acts">
          {has && (
            <button className="text-button" onClick={onOpen} title="The sheet as it was last written">
              Open the last one
            </button>
          )}
          <button className="btn btn-primary" onClick={() => onWrite({ instructions: instructions.trim(), pages })}>
            Write it
          </button>
        </span>
      </div>
    </div>
  );
}

const FORMATS = [
  { id: 'pdf', label: 'PDF' },
  { id: 'md', label: 'Markdown' },
  { id: 'docx', label: 'Word (.docx)' },
  { id: 'txt', label: 'Plain text' },
];

/**
 * S-210, S-229: the cheat sheet's window. It writes the sheet when asked
 * (with the learner's instructions and page count, kept on the server, so
 * Rewrite asks the same), else shows the one kept with the exam. Download
 * saves it as a PDF (fitted to its pages), Markdown, Word or plain text.
 */
export function CheatSheet({ examId, name, write, onClose }: { examId: string; name: string; write: Partial<SheetOptions> | null; onClose(): void }) {
  const [sheet, setSheet] = useState(() => kept.get(examId) ?? null);
  const [state, setState] = useState<'loading' | 'none' | 'writing' | 'ready' | 'failed'>(write ? 'writing' : sheet ? 'ready' : 'loading');
  const [error, setError] = useState('');
  const page = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const run = (options: Partial<SheetOptions>) => {
    if (needsConnection('A cheat sheet', () => run(options))) return onClose();
    setState('writing');
    setError('');
    api
      .writeCheatsheet(examId, options)
      .then((r) => {
        const next = { markdown: r.markdown, options: r.options };
        kept.set(examId, next);
        setSheet(next);
        setState('ready');
        void useApp.getState().loadGraph();
      })
      .catch((e: Error) => {
        setError(e.message);
        setState(kept.has(examId) ? 'ready' : 'failed');
      });
  };

  useEffect(() => {
    dialog.current?.focus();
    // Once, even when React runs the effect twice in development: each write is a call to the learner's AI.
    if (write) {
      if (!started.current) run(write);
      started.current = true;
      return;
    }
    if (kept.has(examId)) return;
    let alive = true;
    api
      .examNotes(examId)
      .then((n) => {
        if (!alive) return;
        if (n.cheatsheet) {
          const next = { markdown: n.cheatsheet, options: n.sheetOptions ?? { instructions: '', pages: 1 } };
          kept.set(examId, next);
          setSheet(next);
        }
        setState(n.cheatsheet ? 'ready' : 'none');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
    // Once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  const file = (ext: string) => `${slug(name, 'exam')}-cheat-sheet.${ext}`;
  const download = async (format: string) => {
    if (!sheet) return;
    if (format === 'pdf') {
      if (page.current) printSheet(page.current, sheet.options.pages);
      return;
    }
    if (format === 'md') return saveBlob(new Blob([`# Cheat sheet: ${name}\n\n${sheet.markdown.trim()}\n`], { type: 'text/markdown' }), file('md'));
    if (format === 'txt') return saveBlob(new Blob([plainText(`# Cheat sheet: ${name}\n\n${sheet.markdown}`)], { type: 'text/plain' }), file('txt'));
    try {
      const res = await fetch('/api/export/docx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: `Cheat sheet: ${name}`, markdown: sheet.markdown, name: file('docx') }) });
      if (!res.ok) throw new Error(`Brain answered ${res.status}.`);
      saveBlob(await res.blob(), file('docx'));
    } catch {
      setError('The Word file could not be made. Check that Brain is still running.');
    }
  };

  // S-242: wide formulas, code and tables are set to fit their column on screen, again whenever the window resizes.
  useLayoutEffect(() => {
    const el = page.current;
    if (!el || state !== 'ready') return;
    fitWide(el);
    const observer = new ResizeObserver(() => fitWide(el));
    observer.observe(el);
    return () => observer.disconnect();
  }, [state, sheet?.markdown]);

  const pages = sheet?.options.pages ?? 1;
  return (
    <div className="dialog-veil sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="dialog sheet-dialog"
        role="dialog"
        aria-label="Cheat sheet"
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="sheet-head">
          <div className="sheet-head-title">
            <h2>Cheat sheet</h2>
            <p className="sheet-for">
              {name}
              {state === 'ready' && sheet && <span className="mono"> · {pages === 1 ? '1 page' : `${pages} pages`}</span>}
            </p>
          </div>
          {state === 'ready' && sheet && (
            <>
              <MenuButton text="Download" label="Download" items={FORMATS} onSelect={(f) => void download(f)} />
              <button className="text-button" onClick={() => run({})} title={sheet.options.instructions ? `Writes it again, asked the same: “${sheet.options.instructions}”, ${pages} ${pages === 1 ? 'page' : 'pages'}` : `Writes it again from your notes as they are now, on ${pages} ${pages === 1 ? 'page' : 'pages'}`}>
                Rewrite
              </button>
            </>
          )}
          <IconButton name="close" label="Close" onClick={onClose} />
        </header>
        {state === 'ready' && sheet ? (
          <article className="sheet-page" ref={page} data-pages={pages}>
            <h1>{name}</h1>
            <RichText text={sheet.markdown} />
          </article>
        ) : (
          <div className="sheet-empty">
            {state === 'loading' && <p className="settings-note">One moment…</p>}
            {state === 'writing' && (
              <p className="settings-note" role="status">
                <span className="draft-dot" aria-hidden="true" /> Writing it from your notes…
              </p>
            )}
            {(state === 'none' || state === 'failed') && (
              <>
                <p>No cheat sheet yet. Close this and choose Write it under Cheat sheet, with what you want on it and how many pages.</p>
                <button className="text-button" onClick={() => run({})}>
                  Write one now
                </button>
              </>
            )}
          </div>
        )}
        {error && <p className="dialog-error">{error}</p>}
      </div>
    </div>
  );
}
