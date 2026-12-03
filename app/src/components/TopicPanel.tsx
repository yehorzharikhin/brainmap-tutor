import { fuzzyFind } from '@brain/core';
import { useEffect, useMemo, useState } from 'react';
import { api, type LevelSteps, type StepProgress, type TopicContext } from '../lib/api';
import { formatHours, levelLabel } from '../lib/format';
import { useApp } from '../lib/store';
import { IconButton } from './Icon';
import { MenuButton } from './Menu';
import { LevelControl, LevelMark } from './LevelMark';
import { Markdown } from './Markdown';
import { MathText } from './RichText';


const SESSION_NAMES: Record<string, string> = {
  learn: 'Learned',
  review: 'Reviewed',
  quiz: 'Quiz',
  calibrate: 'Checked',
  know: 'Checked',
  'teach-back': 'Taught back',
  mock: 'Mock interview',
  project: 'Project',
  capture: 'Logged',
};

const PROJECT_TYPES: Record<string, string> = {
  'mini-project': 'Mini-project',
  research: 'Research project',
  'open-source': 'Open-source contribution',
  competition: 'Competition',
};

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

interface RefRow {
  topicId: string;
  title: string;
  domainId: string;
  level: number;
  note?: string;
  missing?: boolean;
}

function Refs({ rows, onRemove }: { rows: RefRow[]; onRemove?: (id: string) => void }) {
  const select = useApp((s) => s.select);
  return (
    <ul className="refs">
      {rows.map((row) => (
        <li key={`${row.note ?? ''}-${row.topicId}`} className="ref-row">
          <button className="ref" data-missing={row.missing || undefined} onClick={() => select(row.topicId, { fly: true })}>
            <LevelMark level={row.level} size={18} color={`var(--d-${row.domainId}, var(--ink-2))`} />
            <span className="ref-title">{row.title}</span>
            <span className="ref-note">{row.note ?? levelLabel(row.level)}</span>
          </button>
          {onRemove && (
            <button className="ref-remove" onClick={() => onRemove(row.topicId)} aria-label={`Remove ${row.title}`}>
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Finds a topic by name; used to add a prerequisite. */
function TopicFinder({ exclude, onPick, placeholder }: { exclude: Set<string>; onPick: (id: string) => void; placeholder: string }) {
  const graph = useApp((s) => s.graph);
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const q = query.trim();
    if (!graph || q.length < 2) return [];
    return fuzzyFind(q, graph.topics.filter((t) => !exclude.has(t.id)), (t) => t.title, 6);
  }, [graph, query, exclude]);

  return (
    <div className="finder">
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      {matches.length > 0 && (
        <ul>
          {matches.map((t) => (
            <li key={t.id}>
              <button
                onClick={() => {
                  setQuery('');
                  onPick(t.id);
                }}
              >
                {t.title}
                <span className="serif-italic">{graph?.clusters.find((c) => c.id === t.clusterId)?.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim().length >= 2 && matches.length === 0 && <p className="finder-none">No topic by that name.</p>}
    </div>
  );
}

/** S-126: the steps of about half an hour toward the next level; a tick marks one done. */
function Steps({ topicId, steps, onTick, onReached }: { topicId: string; steps: { levels: LevelSteps[]; progress: StepProgress | null }; onTick(): void; onReached(level: number): void }) {
  const p = steps.progress;
  const [all, setAll] = useState(false);
  if (!p?.level) return null;
  const toward = steps.levels[p.level - 1]!;
  const tick = (position: number, done: boolean) => void api.setStep(topicId, toward.level, position, done).then(onTick, () => {});
  // A long level shows what is next; the rest is one click away.
  const from = Math.max(0, Math.min((p.next?.position ?? 1) - 2, toward.steps.length - 5));
  const shown = all || toward.steps.length <= 6 ? toward.steps : toward.steps.slice(from, from + 5);
  return (
    <section className="card-steps" aria-label={`Steps to ${toward.name}`}>
      <h2 className="panel-h">
        Steps to {toward.name}
        <span className="mono" title={`${p.done} of ${p.total} done`}>
          {p.done}/{p.total}
          {p.minutesLeft ? ` · ${p.minutesLeft >= 90 ? `${Math.round(p.minutesLeft / 30) / 2} h` : `${p.minutesLeft} min`} left` : ''}
        </span>
      </h2>
      <ol>
        {shown.map((s) => (
          <li key={s.position} data-done={s.done || undefined} data-now={s.position === p.next?.position || undefined}>
            <button className="step-tick" role="checkbox" aria-checked={s.done} aria-label={s.title} title={s.done ? 'Done. Click to open it again' : 'Mark as done'} onClick={() => tick(s.position, !s.done)} />
            <span className="step-title" title={s.note || undefined}>
              <MathText text={s.title} />
            </span>
            <span className="mono step-min">{s.minutes} min</span>
          </li>
        ))}
      </ol>
      {shown.length < toward.steps.length && (
        <button className="text-button" onClick={() => setAll(true)}>
          All {toward.steps.length} steps
        </button>
      )}
      {p.done === p.total && p.total > 0 && (
        <button className="text-button" onClick={() => onReached(toward.level)}>
          All done: I am at {toward.name} now
        </button>
      )}
    </section>
  );
}

export function TopicPanel() {
  const topicId = useApp((s) => s.topicId);
  const graphStamp = useApp((s) => s.graph?.generatedAt);
  const select = useApp((s) => s.select);
  const edit = useApp((s) => s.edit);
  const openNewTopic = useApp((s) => s.openNewTopic);
  const launch = useApp((s) => s.launch);
  const showToast = useApp((s) => s.showToast);
  const session = useApp((s) => s.session);
  const entry = useApp((s) => s.entry);
  const openEntry = useApp((s) => s.openEntry);
  const [view, setView] = useState<TopicContext | null>(null);
  const [steps, setSteps] = useState<{ topicId: string; levels: LevelSteps[]; progress: StepProgress | null } | null>(null);
  const [ticks, setTicks] = useState(0);
  /** R2b: a topic that is not there is said as such; only a failed request suggests Brain is down. */
  const [failed, setFailed] = useState<false | 'missing' | 'down'>(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [parts, setParts] = useState('');

  useEffect(() => {
    if (!topicId) {
      setView(null);
      return;
    }
    let current = true;
    setFailed(false);
    api
      .context(topicId)
      .then((v) => current && setView(v))
      .catch((e: Error) => current && setFailed(/ 404$/.test(e.message) ? 'missing' : 'down'));
    return () => {
      current = false;
    };
  }, [topicId, graphStamp, session]);

  useEffect(() => {
    if (!topicId) return;
    let current = true;
    api
      .steps(topicId)
      .then((v) => current && setSteps({ topicId, ...v }))
      .catch(() => current && setSteps(null));
    return () => {
      current = false;
    };
  }, [topicId, graphStamp, ticks]);

  // Leaving a topic leaves edit mode.
  useEffect(() => {
    setEditing(false);
    setParts('');
  }, [topicId]);
  useEffect(() => {
    if (view) setTitle(view.topic.title);
  }, [view]);

  if (!topicId) return null;
  const stale = view !== null && view.topic.id !== topicId;
  const id = view?.topic.id ?? topicId;
  const mine = steps && steps.topicId === id ? steps : null;

  const setLevel = (level: number) => {
    if (!view || (level === view.mastery.level && view.mastery.evidence !== 'estimated')) return;
    void edit(() => api.setLevel(id, level));
  };
  const saveTitle = () => {
    if (view && title.trim() && title.trim() !== view.topic.title) void edit(() => api.rename(id, title));
  };
  const copyPrompt = async () => {
    if (!view) return;
    try {
      const { prompt } = await api.prompt(id, 'learn', view.nextLevel ?? undefined);
      await navigator.clipboard.writeText(prompt);
      showToast('Prompt copied. Paste it into any chat, then paste the result back here.');
    } catch {
      showToast('The prompt could not be copied.', { failed: true });
    }
  };
  const inSession = session?.topicId === id;
  const troubles = view?.misconceptions.filter((m) => !m.resolved) ?? [];
  const isProject = view?.topic.kind === 'project';
  const split = async () => {
    const titles = parts.split('\n').map((x) => x.trim()).filter(Boolean);
    const reply = await edit(() => api.split(id, titles));
    if (reply) select(reply.topicIds[0] ?? null, { fly: true });
  };

  return (
    <aside className="panel" data-entry={entry ? 'open' : 'card'} aria-label="Topic">
      <div className="panel-bar">
        {view && (
          <p className="panel-place mono">
            {view.domain?.name} / {view.cluster?.name}
          </p>
        )}
        <div className="panel-tools">
          {view && <IconButton name={entry ? 'collapse' : 'expand'} label={entry ? 'Smaller [Enter]' : 'Expand: everything about this topic [Enter]'} aria-expanded={entry} onClick={() => openEntry(!entry)} />}
          <IconButton name="close" label="Close [Esc]" onClick={() => select(null)} />
        </div>
      </div>

      {failed && <p className="panel-note panel-pad">{failed === 'missing' ? 'This topic is not on your map (it may have been removed or renamed). Find it with /.' : 'This topic could not be loaded. Check that Brain is still running.'}</p>}

      {view && (
        <div className="panel-scroll" data-stale={stale || undefined}>
          <header className="panel-head">
            {editing ? (
              <form
                className="panel-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveTitle();
                }}
              >
                <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Topic name" />
                <button className="btn" type="submit" disabled={!title.trim() || title.trim() === view.topic.title}>
                  Rename
                </button>
              </form>
            ) : (
              <h1 className="panel-title">{view.topic.title}</h1>
            )}
            <p className="panel-summary">
              <MathText text={view.topic.summary} />
            </p>
            {entry && view.goals.length > 0 && (
              <p className="panel-why">
                {view.goals.map((g) => `${g.isTarget ? 'A target of' : 'On the path to'} ${g.title}`).join('. ')}.
              </p>
            )}
          </header>

          <section className="card-level" aria-label="Your level">
            <LevelControl level={view.mastery.level} progress={mine?.progress?.level ? mine.progress : null} onSet={setLevel} />
            {view.mastery.level > 0 && view.mastery.r < 0.9 && <p className="card-due">A short review is due</p>}
          </section>

          {mine && !isProject && <Steps topicId={id} steps={mine} onTick={() => setTicks((n) => n + 1)} onReached={setLevel} />}

          {entry && view.project && (
            <section className="project">
              <h2 className="panel-h">
                {PROJECT_TYPES[view.project.type] ?? 'Project'}
                <span className="project-state" data-ready={view.ready || undefined}>
                  {view.project.status === 'done' ? 'Done' : view.project.status === 'active' ? 'In progress' : view.ready ? 'Available' : 'Locked'}
                </span>
              </h2>
              <p className="project-brief">
                <MathText text={view.project.brief} />
              </p>
              {view.project.why && <p className="panel-note">{view.project.why}</p>}
              {view.project.deliverables.length > 0 && (
                <ul className="rung-objectives">
                  {view.project.deliverables.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {entry && (
            <>
              <section>
                <h2 className="panel-h">Levels</h2>
                <ol className="ladder">
                  {view.topic.levels.map((level, i) => {
                    const n = i + 1;
                    const state = n <= view.mastery.level ? 'done' : n === view.nextLevel ? 'next' : 'later';
                    return (
                      <li key={n} className="rung" data-state={state}>
                        <span className="rung-mark">
                          <LevelMark level={n} size={18} label={false} />
                        </span>
                        <div className="rung-head">
                          <h3>{levelLabel(n)}</h3>
                          <span className="mono">{formatHours(view.hours[i] ?? level.estHours)}</span>
                        </div>
                        {/* The level being walked shows its steps above; while those are its objectives, they are not said twice. */}
                        {!(mine?.progress?.level === n && mine.levels[i]?.origin === 'derived') && (
                          <ul className="rung-objectives">
                            {level.objectives.map((objective) => (
                              <li key={objective}>
                                <MathText text={objective} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ol>
                {view.isDraft && <p className="panel-note">You added this topic. The tutor writes proper objectives the first time you study it.</p>}
              </section>

              <section>
                <h2 className="panel-h">
                  Builds on <span className="mono">{view.prereqs.length}</span>
                </h2>
                {view.prereqs.length === 0 && !editing && <p className="panel-note">Nothing. This is a starting point.</p>}
                <Refs
                  rows={view.prereqs.map((p) => ({
                    topicId: p.topicId,
                    title: p.title,
                    domainId: p.domainId,
                    level: p.have,
                    missing: !p.met,
                    note: p.met ? levelLabel(p.have) : `${levelLabel(p.have)}, needs ${levelLabel(p.needed)}`,
                  }))}
                  onRemove={editing ? (from) => void edit(() => api.removePrereq(id, from)) : undefined}
                />
                {editing && (
                  <TopicFinder
                    placeholder="Add something this builds on…"
                    exclude={new Set([id, ...view.prereqs.map((p) => p.topicId)])}
                    onPick={(from) => void edit(() => api.addPrereq(id, from))}
                  />
                )}
              </section>

              {view.unlocks.length > 0 && (
                <section>
                  <h2 className="panel-h">
                    Leads to <span className="mono">{view.unlocks.length}</span>
                  </h2>
                  <Refs rows={view.unlocks} />
                </section>
              )}

              {(view.bridges.length > 0 || view.helpful.length > 0) && (
                <section>
                  <h2 className="panel-h">Connected to</h2>
                  <Refs
                    rows={[
                      ...view.bridges.map((b) => ({ ...b, note: 'bridge' })),
                      ...view.helpful.map((h) => ({ ...h, note: h.direction === 'in' ? 'helps here' : 'helped by this' })),
                    ]}
                  />
                </section>
              )}

              {troubles.length > 0 && (
                <section>
                  <h2 className="panel-h">
                    Watch out for <span className="mono">{troubles.length}</span>
                  </h2>
                  <ul className="troubles">
                    {troubles.map((m) => (
                      <li key={m.id}>
                        <MathText text={m.text} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {view.note && (
                <section>
                  <h2 className="panel-h">
                    Notes
                    <a className="panel-h-link" href={`obsidian://open?path=${encodeURIComponent(view.note.path)}`}>
                      Open in Obsidian
                    </a>
                  </h2>
                  <Markdown text={view.note.excerpt} />
                </section>
              )}

              {view.recentSessions.length > 0 && (
                <section>
                  <h2 className="panel-h">History</h2>
                  <ol className="history">
                    {/* S-250: sessions left open with nothing recorded are counted, not listed one by one. */}
                    {view.recentSessions.filter((s) => s.summary || s.minutes).map((s, i) => (
                      <li key={`${s.date}-${i}`}>
                        <span className="mono history-date">{shortDate(s.date)}</span>
                        <span className="history-what">
                          {SESSION_NAMES[s.type] ?? s.type}
                          {s.levelAfter !== null && s.levelAfter !== undefined && <span className="serif-italic">{levelLabel(s.levelAfter)}</span>}
                        </span>
                        <span className="mono history-time">{s.minutes ? `${Math.round(s.minutes)} min` : 'in progress'}</span>
                        {s.summary && (
                          <p>
                            <MathText text={s.summary} />
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                  {view.recentSessions.some((s) => !s.summary && !s.minutes) && (
                    <p className="panel-note">
                      and {view.recentSessions.filter((s) => !s.summary && !s.minutes).length} left open with nothing recorded
                    </p>
                  )}
                </section>
              )}

              {!editing && (
                <section className="panel-more-actions">
                  {/* S-250: the rarer actions behind one menu. */}
                  <MenuButton
                    text="More"
                    label="More actions"
                    align="start"
                    side="above"
                    items={[
                      { id: 'edit', label: 'Edit' },
                      { id: 'rate', label: 'Rate this cluster (K)' },
                      { id: 'calibrate', label: 'Check my level with the tutor' },
                      { id: 'copy', label: 'Copy a prompt for another chat' },
                      { id: 'paste', label: 'Paste a result' },
                    ]}
                    onSelect={(action) => {
                      if (action === 'edit') setEditing(true);
                      else if (action === 'rate') useApp.getState().openRating(id);
                      else if (action === 'calibrate') void launch('calibrate', id);
                      else if (action === 'copy') void copyPrompt();
                      else useApp.getState().openPaste({ text: '' });
                    }}
                  />
                </section>
              )}

              {editing && (
                <section className="panel-edit">
                  <h2 className="panel-h">
                    Reshape
                    <button className="panel-h-link text-button" onClick={() => setEditing(false)}>
                      Done
                    </button>
                  </h2>
                  <button className="btn" onClick={() => openNewTopic({ clusterId: view.topic.clusterId, prereq: id })}>
                    Add a topic that builds on this
                  </button>
                  <label className="panel-split">
                    <span>Split into smaller topics, one name per line. They take over this topic's links, level and goals.</span>
                    <textarea value={parts} onChange={(e) => setParts(e.target.value)} rows={3} placeholder={`${view.topic.title}: basics\n${view.topic.title}: advanced`} />
                  </label>
                  <button className="btn" disabled={parts.split('\n').filter((x) => x.trim()).length < 2} onClick={split}>
                    Split
                  </button>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {view && <PanelFoot id={id} view={view} inSession={inSession} isProject={isProject} setLevel={setLevel} progress={mine?.progress ?? null} entry={entry} />}
    </aside>
  );
}

type PanelView = Awaited<ReturnType<typeof api.topic>>;

/**
 * What you can do with a topic (S-59, S-136): the one filled button is the
 * most useful next step. The card adds only Quiz me; the rest (review,
 * practice, relearning from a level, lowering a level) waits behind More.
 */
function PanelFoot({ id, view, inSession, isProject, setLevel, progress, entry }: { id: string; view: PanelView; inSession: boolean; isProject: boolean; setLevel(level: number): void; progress: StepProgress | null; entry: boolean }) {
  const launch = useApp((s) => s.launch);
  const learnTopic = useApp((s) => s.learnTopic);
  const select = useApp((s) => s.select);
  const place = useApp((s) => s.sessionPlace);
  const openEntry = useApp((s) => s.openEntry);
  const [relearn, setRelearn] = useState(false);
  const level = view.mastery.level;
  const fading = level >= 1 && view.mastery.r < 0.9;
  const primary: 'review' | 'learn' | 'practice' | null = fading ? 'review' : view.nextLevel === null ? (level >= 1 ? 'practice' : null) : view.ready ? 'learn' : null;
  const inApp = place === 'app';
  const started = Boolean(progress?.level && progress.done > 0 && progress.next);

  if (inSession) {
    return (
      <footer className="panel-foot">
        <p className="panel-foot-note panel-foot-live">
          <span className="bar-session-dot" aria-hidden="true" />
          A session on this topic is in progress.
          {inApp && (
            <button className="text-button" onClick={() => learnTopic(id)}>
              Go to it
            </button>
          )}
          <button className="text-button" onClick={() => void api.closeSession()}>
            End it
          </button>
        </p>
      </footer>
    );
  }

  return (
    <footer className="panel-foot">
      {primary === 'review' ? (
        <>
          <button className="btn btn-primary btn-large" onClick={() => void launch('review', id)}>
            Review
          </button>
          <span className="mono panel-foot-time">10 min</span>
        </>
      ) : primary === 'practice' ? (
        <>
          <button className="btn btn-primary btn-large" onClick={() => learnTopic(id, 'practice')}>
            Practice
          </button>
          <span className="mono panel-foot-time">15 min</span>
        </>
      ) : primary === 'learn' ? (
        <>
          <button className="btn btn-primary btn-large" onClick={() => void launch('learn', id, view.nextLevel ?? undefined)} title={`Learn to ${levelLabel(view.nextLevel!)}`}>
            {isProject ? 'Start project' : started ? 'Continue' : 'Learn'}
          </button>
          <span className="mono panel-foot-time">{started && progress?.next ? `step ${progress.next.position} of ${progress.total}` : `to ${levelLabel(view.nextLevel!)} · ${formatHours(view.hours[view.nextLevel! - 1] ?? 0)}`}</span>
        </>
      ) : view.nextLevel !== null ? (
        <p className="panel-foot-note">
          {isProject ? 'Locked.' : `Not ready for ${levelLabel(view.nextLevel)}.`} First:{' '}
          {view.missing.map((m, i) => (
            <span key={m.topicId}>
              {i > 0 && ', '}
              <button className="link" onClick={() => select(m.topicId, { fly: true })}>
                {m.title}
              </button>{' '}
              to {levelLabel(m.requiredLevel)}
            </span>
          ))}
          .
        </p>
      ) : null}
      <div className="panel-foot-more">
        {entry && primary !== 'learn' && view.nextLevel !== null && view.ready && (
          <button className="text-button" onClick={() => void launch('learn', id, view.nextLevel ?? undefined)}>
            Learn to {levelLabel(view.nextLevel)}
          </button>
        )}
        {entry && level >= 1 && primary !== 'review' && (
          <button className="text-button" onClick={() => void launch('review', id)}>
            Review
          </button>
        )}
        {entry && level >= 1 && primary !== 'practice' && inApp && (
          <button className="text-button" onClick={() => learnTopic(id, 'practice')}>
            Practice
          </button>
        )}
        {entry && level >= 1 && inApp && (
          <button className="text-button" aria-expanded={relearn} onClick={() => setRelearn(!relearn)}>
            Relearn
          </button>
        )}
        <button className="text-button" onClick={() => void launch('quiz', id)}>
          Quiz me
        </button>
        {entry && level >= 1 && (
          <button className="text-button" onClick={() => setLevel(level - 1)} title="Count this topic one level lower, for when you have forgotten it">
            Lower my level
          </button>
        )}
        {!entry && (
          <button className="text-button" onClick={() => openEntry(true)}>
            More
          </button>
        )}
      </div>
      {entry && relearn && (
        <div className="panel-foot-more panel-foot-relearn" role="group" aria-label="Relearn from">
          <span className="panel-foot-note">Start again from</span>
          {[1, 2, 3]
            .filter((l) => l <= level)
            .map((l) => (
              <button key={l} className="text-button" onClick={() => learnTopic(id, 'relearn', l)}>
                {levelLabel(l)}
              </button>
            ))}
        </div>
      )}
    </footer>
  );
}
