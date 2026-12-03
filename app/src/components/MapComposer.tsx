import { useEffect, useState, type DragEvent } from 'react';
import { useMapEdit, type Drafting } from '../lib/mapedit';
import { useApp } from '../lib/store';
import { SourceBox, usePasteFiles, useSourceState } from './SourceBox';


/** Seconds since a start, ticking while shown. */
function useElapsed(since: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  if (since === null) return '';
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** One line while the learner's model drafts: who is writing, how far, how long, and a way to stop. */
export function DraftProgress({ drafting, onStop, building = false }: { drafting: Drafting; onStop(): void; building?: boolean }) {
  const elapsed = useElapsed(drafting.startedAt);
  const what = building ? 'Drawing your map' : drafting.refining ? 'Redrafting' : 'Drafting';
  return (
    <div className="draft-progress" role="status" aria-live="polite">
      <span className="draft-dot" aria-hidden="true" />
      <span>
        {what}
        {drafting.model ? ` with ${drafting.model}` : ''}…
      </span>
      <span className="mono">
        {drafting.topics > 0 ? `${drafting.topics} ${drafting.topics === 1 ? 'topic' : 'topics'} so far · ` : ''}
        {elapsed}
      </span>
      <button className="text-button" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}

/** Files can be dropped anywhere on the element that spreads these props. */
export function useFileDrop() {
  const addFiles = useMapEdit((s) => s.addFiles);
  const [over, setOver] = useState(false);
  const props = {
    onDragOver: (e: DragEvent) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget === e.target) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      setOver(false);
      void addFiles(e.dataTransfer.files);
    },
    'data-drop': over || undefined,
  };
  return props;
}

/**
 * "Add" (S-115): the learner's words, voice, files, pictures or a web page go
 * to their model, which drafts a change shown on the map before anything is
 * applied. The same box as Build my map.
 */
export function MapComposer() {
  const composer = useMapEdit((s) => s.composer);
  const drafting = useMapEdit((s) => s.drafting);
  const error = useMapEdit((s) => s.error);
  const note = useMapEdit((s) => s.note);
  const budgetAsk = useMapEdit((s) => s.budgetAsk);
  const close = useMapEdit((s) => s.closeComposer);
  const draft = useMapEdit((s) => s.draft);
  const stop = useMapEdit((s) => s.stop);
  const drop = useFileDrop();
  const paste = usePasteFiles();
  const { reading, hasFiles, hasText } = useSourceState();

  if (!composer || composer.kind === 'build') return null;
  const growing = composer.kind === 'grow';
  const course = composer.kind === 'course';
  const ready = growing || hasText || hasFiles;
  // S-186: one Add; a course is a switch inside it, not another way in.
  const name = growing ? `After ${composer.clusterName}` : 'Add';
  const missing = course ? 'A course needs its syllabus: a file, a link, a screenshot, or what it covers in words.' : 'A few words, a file or a link.';

  const submit = async () => {
    if (!ready || drafting || reading) return;
    // The preview lives on the map: go there when the draft is ready.
    if (await draft()) useApp.getState().navigate('graph');
  };

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog map-composer" role="dialog" aria-label={name} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())} onPaste={paste} {...drop}>
        <header className="composer-head">
          <h2>{name}</h2>
        </header>
        <SourceBox
          label={growing ? 'Anything in particular' : course ? 'Anything about the course' : 'What to add or change'}
          rows={growing || course ? 2 : 3}
          autoFocus
          files={!growing}
          disabled={Boolean(drafting)}
          placeholder={growing ? 'Anything in particular? (optional)' : course ? 'Anything to know? I already know Fourier series…' : 'What do you want on your map?'}
          onSubmit={() => void submit()}
          extra={
            /* S-186: Explore further lives here now: one quiet word beside the tools while the box is empty. */
            !ready && !course && !growing ? (
              <button type="button" className="text-button composer-suggest" onClick={() => useMapEdit.getState().exploreFurther()} title="Topics just past what you already know">
                Suggest what's next
              </button>
            ) : null
          }
        />
        {/* S-212: no switch: a name in this field makes it a course (its own view, its exams, the tutor teaching to its materials). */}
        {!growing && (
          <input
            className="composer-title"
            value={composer.courseTitle ?? ''}
            onChange={(e) => useMapEdit.getState().setCourse(e.target.value.trim().length > 0, e.target.value)}
            placeholder="Course name (optional)"
            aria-label="Course name"
            title="With a name, this becomes a course: it gets its own view on the map and its exams, and the tutor teaches to its materials"
            disabled={Boolean(drafting)}
          />
        )}
        {drop['data-drop'] && <p className="drop-hint">Drop to attach</p>}
        {error && <p className="dialog-error">{error}</p>}
        {/* R2b: "nothing new to add" is an answer; the model's words say where to go instead. */}
        {note && !error && <p className="dialog-note composer-note">{note}</p>}
        {budgetAsk && (
          <p className="dialog-note">
            Today’s budget is used up.{' '}
            <button className="text-button" onClick={() => void draft({ confirm: true })}>
              Draft anyway
            </button>
          </p>
        )}
        {drafting ? (
          <DraftProgress drafting={drafting} onStop={stop} />
        ) : (
          <div className="dialog-actions">
            {!ready && course && <p className="composer-missing">{missing}</p>}
            <button type="button" className="text-button" onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={!ready || reading} title={ready ? undefined : missing}>
              {course ? 'Draft course' : 'Draft'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
