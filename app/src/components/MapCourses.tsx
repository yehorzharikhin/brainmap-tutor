import { useEffect, useRef, useState } from 'react';
import { countdown, daysUntil, friendlyDate } from '../lib/dates';
import { api, type CourseView, type ExamView, type GraphView } from '../lib/api';
import { fetchPage, readDocument, TokenNeeded } from '../lib/files';
import { readinessOf, useWalk } from '../lib/walk';
import { useApp } from '../lib/store';
import { Icon, IconButton } from './Icon';
import { LevelMark } from './LevelMark';
import { TokenField } from './SourceBox';

/** Topics of a set at Solid or above, the level an exam asks for. */
const readyOf = (graph: GraphView, ids: string[]) => ids.filter((id) => (graph.mastery[id]?.level ?? 0) >= 2).length;

/**
 * My courses on the map (S-138, S-139, S-211). Pointing at the word lists the
 * courses (the list waits a moment before it closes); pointing at a course
 * lights its topics softly, the map staying where it is; a click pins it:
 * the map goes there, the rest steps back, and its exams and topics show. Pointing at
 * an exam lights what that exam covers, softly; a click on an exam keeps it lit (S-226).
 */
export function MapCourses({ graph }: { graph: GraphView }) {
  const scope = useApp((s) => s.scope);
  const setScope = useApp((s) => s.setScope);
  const setHighlight = useApp((s) => s.setHighlight);
  const [over, setOver] = useState(false);
  const courses = graph.courses ?? [];
  const pinned = scope?.kind === 'course' ? courses.find((c) => c.id === scope.id) : undefined;
  const open = over || Boolean(pinned);

  // S-211: the list does not vanish the instant the pointer slips off it on the way down: it waits a moment.
  const closing = useRef<number | undefined>(undefined);
  // Only a mouse points (a finger's tap leaves again at once, and the list it had opened closed under it). A tap is
  // a focus and a click at once: the click must not close what that same tap has just opened.
  const entered = useRef(0);
  const enter = () => {
    window.clearTimeout(closing.current);
    if (!over) entered.current = performance.now();
    setOver(true);
  };
  const leave = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => {
      setOver(false);
      setHighlight(null);
    }, 220);
  };
  const pin = (course: CourseView) => {
    setHighlight(null);
    const unpin = pinned?.id === course.id;
    setScope(unpin ? null : { kind: 'course', id: course.id });
    // Back to the whole map, as it was before the course was lit.
    if (unpin) useApp.getState().fitMap();
  };

  // S-186: a course is added through Add (its "A course" switch); with none yet there is nothing to show here.
  if (courses.length === 0) return null;
  return (
    <div className="courses" data-open={open || undefined} onPointerEnter={(e) => e.pointerType === 'mouse' && enter()} onPointerLeave={(e) => e.pointerType === 'mouse' && leave()} onFocus={enter} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && leave()}>
      <button className="courses-toggle" data-current={pinned ? true : undefined} aria-expanded={open} onClick={() => setOver(performance.now() - entered.current < 400 ? true : !over)}>
        Courses
      </button>
      {open && (
        <div className="courses-body">
          {courses.length > 0 && (
            <ul className="courses-list" aria-label="My courses">
              {courses.map((c) => (
                <li key={c.id}>
                  <button
                    className="course-row"
                    aria-pressed={pinned?.id === c.id}
                    title={pinned?.id === c.id ? 'Click to show the whole map again' : 'Click to go to it and keep it lit'}
                    onMouseEnter={() => pinned?.id !== c.id && setHighlight({ topicIds: c.topicIds, key: `c:${c.id}`, quiet: true })}
                    onMouseLeave={() => setHighlight(null)}
                    onClick={() => pin(c)}
                  >
                    <span className="course-name">{c.title}</span>
                    <span className="mono" title="Topics at Solid or above">
                      {readyOf(graph, c.topicIds)}/{c.topicIds.length}
                    </span>
                  </button>
                  {pinned?.id === c.id && <IconButton name="close" size={12} label="Show the whole map again" onClick={() => pin(c)} />}
                </li>
              ))}
            </ul>
          )}
          {pinned && <CourseDetail graph={graph} course={pinned} />}
        </div>
      )}
    </div>
  );
}

/**
 * A pinned course: its exams and its topics. S-226: pointing at an exam lights what it covers softly
 * (the map stays where it is); a click pins it (it stays lit after the pointer leaves, until clicked
 * again or Escape), and the pinned exam can be renamed, dated, studied for and its topics chosen.
 */
function CourseDetail({ graph, course }: { graph: GraphView; course: CourseView }) {
  const select = useApp((s) => s.select);
  const setHighlight = useApp((s) => s.setHighlight);
  const pointed = useApp((s) => s.pointed);
  const setPointed = useApp((s) => s.setPointed);
  const loadGraph = useApp((s) => s.loadGraph);
  const showToast = useApp((s) => s.showToast);
  const examId = useApp((s) => s.examPin);
  const setExamId = useApp((s) => s.setExamPin);
  /** The exam whose trash was pressed once: a second press removes it. */
  const [armed, setArmed] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const exam = course.exams.find((e) => e.id === examId) ?? null;
  // S-213: a chosen exam's topics come first, in the order to learn them; then the rest of the course.
  const order = exam ? [...exam.topicIds, ...course.topicIds.filter((id) => !exam.topicIds.includes(id))] : course.topicIds;
  const topics = order.map((id) => graph.topics.find((t) => t.id === id)).filter((t) => t !== undefined);
  const failed = () => showToast('That did not work. Check that Brain is still running.', { failed: true });

  // S-243: pointed at, an exam's topics are marked strongly while the rest stays dimmed, the map where it is.
  // Leaving a row waits a moment, so moving to the next exam never flashes the whole course in between.
  const letGo = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(letGo.current), []);
  const light = (e: ExamView | null) => {
    window.clearTimeout(letGo.current);
    if (e && e.id !== examId) setHighlight({ topicIds: e.topicIds, key: `e:${e.id}:${e.topicIds.length}`, strong: true });
    else if (e) setHighlight(null);
    else letGo.current = window.setTimeout(() => setHighlight(null), 160);
  };
  const choose = (e: ExamView) => {
    setHighlight(null);
    setExamId(examId === e.id ? null : e.id);
  };
  const add = async () => {
    if (!title.trim()) return;
    try {
      const { exam: made } = await api.addExam(course.id, { title: title.trim(), date: date || null });
      setTitle('');
      setDate('');
      setAdding(false);
      await loadGraph();
      setExamId(made.id);
    } catch {
      failed();
    }
  };
  const toggleTopic = async (topicId: string) => {
    if (!exam) return;
    const topicIds = exam.topicIds.includes(topicId) ? exam.topicIds.filter((x) => x !== topicId) : [...exam.topicIds, topicId];
    try {
      await api.updateExam(exam.id, { topicIds });
      await loadGraph();
    } catch {
      failed();
    }
  };
  const remove = async (e: ExamView) => {
    if (armed !== e.id) return setArmed(e.id);
    setArmed(null);
    try {
      await api.removeExam(e.id);
      if (examId === e.id) setExamId(null);
      setHighlight(null);
      await loadGraph();
    } catch {
      failed();
    }
  };

  return (
    <div className="course-detail">
      <Materials course={course} exam={exam} />

      <h3 className="course-h">
        Exams
        {/* S-213: the one plus for an exam, where exams are. */}
        <IconButton name={adding ? 'close' : 'plus'} size={13} label={adding ? 'Not now' : 'Add an exam'} onClick={() => setAdding(!adding)} />
      </h3>
      {course.exams.length > 0 && (
        <ul className="exam-list">
          {course.exams.map((e) => {
            const ready = readinessOf(graph, e.topicIds);
            return (
              <li key={e.id}>
                <button
                  className="course-row exam-row"
                  aria-pressed={examId === e.id}
                  data-sat={Boolean(e.result) || undefined}
                  title={examId === e.id ? 'Lit on the map. Click to let it go' : `${e.scope ? `${e.scope}. ` : ''}Click to keep its topics lit, choose what it covers and study for it`}
                  onMouseEnter={() => light(e)}
                  onMouseLeave={() => light(null)}
                  onFocus={() => light(e)}
                  onBlur={() => light(null)}
                  onClick={() => choose(e)}
                >
                  <span className="course-name">{e.title}</span>
                  {e.result ? (
                    <span className="exam-result">{e.result}</span>
                  ) : (
                    <span className="mono exam-ready" title={`Ready: ${ready.ready} of ${ready.total} topics at Solid; ${ready.percent}% of the work up to Solid done`}>
                      {ready.total ? `${ready.percent}%` : '–'}
                    </span>
                  )}
                  {e.date && (
                    <span className="exam-when">
                      {friendlyDate(e.date)} · {countdown(e.date)}
                    </span>
                  )}
                </button>
                {/* S-213: once its day has passed, an exam asks how it went; rated, it is done. */}
                {!e.result && e.date && daysUntil(e.date) < 0 ? (
                  <ExamResult exam={e} onSaved={() => void loadGraph()} />
                ) : (
                  !e.result && (
                    <button className="text-button exam-prepare" disabled={e.topicIds.length === 0} title="Opens this exam's workspace in Learn" onClick={() => useWalk.getState().openExam(e.id, { start: true })}>
                      Prepare
                    </button>
                  )
                )}
                <IconButton name="trash" size={13} className="row-act" data-armed={armed === e.id || undefined} label={armed === e.id ? `Press again to remove ${e.title}` : `Remove ${e.title}`} onClick={() => void remove(e)} onMouseLeave={() => setArmed(null)} />
              </li>
            );
          })}
        </ul>
      )}
      {exam && <PinnedExam key={exam.id} graph={graph} exam={exam} onSaved={() => void loadGraph()} />}
      {adding && (
        <form
          className="exam-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(false))} placeholder="Midterm" aria-label="Exam name" />
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Exam date (optional)" />
          <button className="text-button" type="submit" disabled={!title.trim()}>
            Add
          </button>
        </form>
      )}

      <h3 className="course-h">
        {exam ? `In ${exam.title}` : 'Topics'}
        <span className="mono">{exam ? `${exam.topicIds.length}/${topics.length}` : topics.length}</span>
      </h3>
      <ul className="course-topics">
        {topics.map((t) => {
          const inExam = exam?.topicIds.includes(t.id) ?? false;
          return (
            <li key={t.id} data-out={(exam && !inExam) || undefined}>
              {exam && (
                <button className="exam-tick" role="checkbox" aria-checked={inExam} aria-label={`${t.title} is in ${exam.title}`} title={inExam ? 'In this exam. Click to leave it out' : 'Not in this exam. Click to include it'} onClick={() => void toggleTopic(t.id)}>
                  <Icon name="check" size={13} />
                </button>
              )}
              {/* S-181: pointing at a row pulses its mark on the map; pointing at the mark lights the row. */}
              <button
                className="course-topic"
                data-pointed={pointed?.id === t.id || undefined}
                onMouseEnter={() => setPointed({ id: t.id, from: 'card' })}
                onMouseLeave={() => setPointed(null)}
                onFocus={() => setPointed({ id: t.id, from: 'card' })}
                onBlur={() => setPointed(null)}
                onClick={() => select(t.id, { fly: true })}
              >
                <LevelMark level={graph.mastery[t.id]?.level ?? 0} size={16} />
                <span>{t.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * S-141, S-184: a course's materials, first in its card: files (picked or
 * dropped anywhere on the card), a web page (a Canvas course asks for its
 * token in place, S-182) or pasted text. The tutor reads them in sessions;
 * exams they name join the course (S-183).
 */
function Materials({ course, exam }: { course: CourseView; exam: ExamView | null }) {
  const loadGraph = useApp((s) => s.loadGraph);
  const showToast = useApp((s) => s.showToast);
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<'link' | 'text' | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<{ url: string; message: string; tokenUrl?: string } | null>(null);
  const [over, setOver] = useState(false);
  /** The document whose trash was pressed once: a second press removes it. */
  const [armed, setArmed] = useState<number | null>(null);
  // S-213: with an exam chosen, these are its own materials, and what is added is for it.
  const shown = exam ? course.materials.filter((x) => x.examId === exam.id) : course.materials;
  const remove = async (id: number) => {
    if (armed !== id) return setArmed(id);
    setArmed(null);
    try {
      await api.removeMaterial(id);
      await loadGraph();
    } catch {
      showToast('That did not work. Check that Brain is still running.', { failed: true });
    }
  };

  const add = async (name: string, text: string): Promise<string[]> => {
    const out = await api.addCourseMaterial(course.id, name, text, exam?.id);
    await loadGraph();
    return out.exams?.added ?? [];
  };
  const said = (what: string, exams: string[]) => showToast(exams.length ? `${what}. Found ${exams.join(' and ')} in it` : what);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      setAdding(null);
      setValue('');
    } catch (e) {
      if (e instanceof TokenNeeded) setToken({ url: value.trim() || token?.url || '', message: e.message, tokenUrl: e.tokenUrl });
      else showToast((e as Error).message || 'That could not be read.', { failed: true });
    } finally {
      setBusy(false);
    }
  };
  const addFiles = (files: FileList | File[]) =>
    run(async () => {
      const list = [...files];
      const exams: string[] = [];
      for (const file of list) {
        const doc = await readDocument(file);
        exams.push(...(await add(file.name, doc.text)));
      }
      said(list.length === 1 ? `Added ${list[0]!.name}` : `Added ${list.length} files`, exams);
    });
  const readPage = (url: string, withToken?: string) =>
    run(async () => {
      const page = await fetchPage(url, withToken);
      setToken(null);
      said(`Added ${page.name}`, await add(page.name, page.text));
    });
  const submit = () => {
    const v = value.trim();
    if (!v) return;
    if (adding === 'link') return void readPage(v);
    void run(async () => said('Added your text', await add(`Pasted text (${v.split(/\s+/).slice(0, 4).join(' ')}…)`, v)));
  };

  return (
    <section
      className="course-materials-box"
      data-over={over || undefined}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        void addFiles(e.dataTransfer.files);
      }}
      onPaste={(e) => {
        // S-212: a screenshot (or a copied file) pasted into the box is read and kept as material.
        const files = [...e.clipboardData.files];
        if (files.length === 0) return;
        e.preventDefault();
        void addFiles(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `Screenshot ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${files.length > 1 ? ` ${i + 1}` : ''}.png`, { type: f.type }))));
      }}
    >
      <h3 className="course-h" title="The tutor reads these when you learn one of the course's topics; exams they name join the course">
        {exam ? `Materials for ${exam.title}` : 'Materials'}
        <span className="mono">{shown.length}</span>
      </h3>
      {shown.length > 0 && (
        <ul className="course-materials">
          {shown.map((m) => {
            const forExam = !exam && m.examId ? course.exams.find((e) => e.id === m.examId)?.title : undefined;
            return (
              <li key={m.id} title={`${m.name} · ${Math.round(m.chars / 100) / 10}k characters`}>
                <span className="material-name">{m.name}</span>
                {forExam && <span className="material-for">{forExam}</span>}
                <IconButton name="trash" size={12} className="row-act" data-armed={armed === m.id || undefined} label={armed === m.id ? `Press again to remove ${m.name}` : `Remove ${m.name}`} onClick={() => void remove(m.id)} onMouseLeave={() => setArmed(null)} />
              </li>
            );
          })}
        </ul>
      )}
      {token ? (
        <>
          <TokenField message={token.message} tokenUrl={token.tokenUrl} onToken={(t) => void readPage(token.url, t)} />
          <button className="text-button token-cancel" onClick={() => (setToken(null), setAdding(null), setValue(''))}>
            Not now
          </button>
        </>
      ) : adding ? (
        <form
          className="exam-add material-add"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {adding === 'link' ? (
            <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(null))} placeholder="Course site, Canvas, a worksheet…" aria-label="Web address" disabled={busy} />
          ) : (
            <textarea autoFocus rows={3} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdding(null))} placeholder="Notes, a problem sheet, the exam's scope…" aria-label="Text to add" disabled={busy} />
          )}
          <span className="material-add-acts">
            <button className="text-button" type="submit" disabled={busy || !value.trim()}>
              {busy ? 'Reading…' : 'Add'}
            </button>
            {/* S-213: the box closes without Escape too. */}
            <IconButton name="close" size={12} type="button" label="Close" onClick={() => (setAdding(null), setValue(''))} />
          </span>
        </form>
      ) : (
        <p className="material-tools">
          <button className="text-button" disabled={busy} onClick={() => picker.current?.click()} title="Syllabus, slides, worksheets, notes; or drop them here">
            <Icon name="attach" size={13} />
            Files
          </button>
          <button className="text-button" disabled={busy} onClick={() => setAdding('link')} title="A web page or a Canvas course">
            <Icon name="link" size={13} />
            Page
          </button>
          <button className="text-button" disabled={busy} onClick={() => setAdding('text')} title="Paste text">
            <Icon name="code" size={13} />
            Text
          </button>
          {busy && <span className="mono">reading…</span>}
          <input ref={picker} type="file" multiple hidden accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,image/png,image/jpeg,image/webp,image/gif" onChange={(e) => (e.target.files?.length && void addFiles(e.target.files), (e.target.value = ''))} data-testid="material-input" />
        </p>
      )}
    </section>
  );
}

/** S-213: how a past exam went, in a word or a grade; saving it marks the exam as done. */
function ExamResult({ exam, onSaved }: { exam: ExamView; onSaved(): void }) {
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const save = async () => {
    if (!value.trim()) return;
    try {
      await api.updateExam(exam.id, { result: value.trim() });
      onSaved();
    } catch {
      useApp.getState().showToast('That did not work. Check that Brain is still running.', { failed: true });
    }
  };
  if (!open) {
    return (
      <button className="text-button exam-prepare exam-rate" onClick={() => setOpen(true)} title="Say how it went, a word or the grade; the exam is then done">
        How did it go?
      </button>
    );
  }
  return (
    <form
      className="exam-result-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => (value.trim() ? void save() : setOpen(false))} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))} placeholder="A grade or a word" aria-label={`How ${exam.title} went: a grade or a word`} maxLength={40} />
    </form>
  );
}

/**
 * S-226: the pinned exam: its name and date, changed in place (saved on Enter, on leaving the field,
 * or as soon as a date is picked), how ready it is, and "Study for this exam": a round of reviews of
 * its topics, weakest first.
 */
export function PinnedExam({ graph, exam, onSaved, write = api.updateExam }: { graph: GraphView; exam: ExamView; onSaved(): void; write?: (id: string, patch: { title?: string; date?: string | null }) => Promise<unknown> }) {
  const [title, setTitle] = useState(exam.title);
  const ready = readinessOf(graph, exam.topicIds);
  const save = async (patch: { title?: string; date?: string | null }) => {
    try {
      await write(exam.id, patch);
      onSaved();
    } catch {
      useApp.getState().showToast('That did not work. Check that Brain is still running.', { failed: true });
    }
  };
  const rename = () => {
    const next = title.trim();
    if (!next) return setTitle(exam.title);
    if (next !== exam.title) void save({ title: next });
  };
  return (
    <div className="exam-pinned">
      <form
        className="exam-add exam-edit"
        onSubmit={(e) => {
          e.preventDefault();
          rename();
        }}
      >
        <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setTitle(exam.title), e.currentTarget.blur())} aria-label={`Name of ${exam.title}`} maxLength={120} />
        <input type="date" value={exam.date ?? ''} onChange={(e) => void save({ date: e.target.value || null })} aria-label={`Date of ${exam.title}`} />
        <span className="exam-when">{exam.date ? countdown(exam.date) : 'no date yet'}</span>
      </form>
      <p className="exam-pinned-acts">
        <span className="exam-ready-line">
          {ready.total ? (
            <>
              <span className="mono">{ready.percent}%</span> ready · {ready.ready} of {ready.total} at Solid
            </>
          ) : (
            'Tick the topics it covers below'
          )}
        </span>
        <button className="text-button exam-study" disabled={ready.total === 0} title="Reviews its topics one after another, the weakest first" onClick={() => useWalk.getState().study(exam.id)}>
          Study for this exam
        </button>
      </p>
    </div>
  );
}
