import { courseTopicIds, describePlan, LEVEL_NAMES, trimPlan, type PlanTopic } from '@brain/core';
import { MicButton } from './MicButton';
import { useMemo, useState } from 'react';
import { useDictation } from '../lib/dictation';
import { keyOf, leftOut, useMapEdit, type Applied, type ProposalView } from '../lib/mapedit';
import type { TopicMark } from '@brain/server/mapedit';
import { useApp } from '../lib/store';
import { DraftProgress } from './MapComposer';
import { IconButton } from './Icon';
import { MathText } from './RichText';

const ORIGIN: Record<ProposalView['origin'], string> = {
  build: 'Drafted from your answers',
  add: 'From your words',
  grow: 'Next topics',
  tutor: 'From the tutor',
  course: 'A course',
};

const MARK_NOTE: Record<TopicMark, string> = { know: 'you know it · Solid', new: 'new to you' };

/**
 * A line of the proposal; clicking it leaves that part out, clicking again
 * brings it back. Topic lines also take the learner's marks (S-64): Know it,
 * New to me, Remove.
 */
function Change({ id, title, note, out, sub = false, onToggle, mark, onMark }: { id: string; title: string; note?: string; out: boolean; sub?: boolean; onToggle(id: string): void; mark?: TopicMark; onMark?: (id: string, mark: TopicMark | null) => void }) {
  const shown = out ? 'left out' : mark ? MARK_NOTE[mark] : note;
  return (
    <li className="change-row" data-mark={mark} data-out={out || undefined}>
      <button className="change" data-sub={sub || undefined} aria-pressed={!out} onClick={() => onToggle(id)} title={out ? 'Left out. Click to bring it back.' : 'Click to leave it out'}>
        <span className="change-title">{title}</span>
        {shown && <span className="change-note mono">{shown}</span>}
      </button>
      {onMark && (
        <span className="change-marks" role="group" aria-label={`Mark ${title}`}>
          <button className="mark-word" aria-pressed={mark === 'know'} onClick={() => onMark(id, mark === 'know' ? null : 'know')}>
            Know it
          </button>
          <button className="mark-word" aria-pressed={mark === 'new'} onClick={() => onMark(id, mark === 'new' ? null : 'new')}>
            New to me
          </button>
          <button className="mark-word" aria-pressed={out} onClick={() => onToggle(id)}>
            Remove
          </button>
        </span>
      )}
    </li>
  );
}

/** The refinements so far (S-64): what the learner asked each time and what the draft was before. */
function Rounds({ rounds, now }: { rounds: ProposalView['rounds']; now: string }) {
  if (!rounds.length) return null;
  return (
    <ol className="refine-rounds" aria-label="Changes asked for">
      {rounds.map((r, i) => (
        <li key={i}>
          <span className="refine-was mono">{r.before}</span>
          <span className="refine-ask">
            <span className="mono">You</span> {r.feedback}
          </span>
        </li>
      ))}
      <li data-now>
        <span className="refine-was mono">Now: {now}</span>
      </li>
    </ol>
  );
}

const guess = (t: PlanTopic) => (t.level > 0 ? LEVEL_NAMES[t.level]! : '');

/**
 * The proposed change, beside its preview on the map: what it adds, updates,
 * moves and renames, grouped by place. A line can be left out by clicking it;
 * the change can be redrafted in words; Apply makes it one undoable edit.
 */
export function ProposalPanel() {
  const proposal = useMapEdit((s) => s.proposal);
  const leaveOut = useMapEdit((s) => s.leaveOut);
  const toggle = useMapEdit((s) => s.toggle);
  const marks = useMapEdit((s) => s.marks);
  const mark = useMapEdit((s) => s.mark);
  const apply = useMapEdit((s) => s.apply);
  const discard = useMapEdit((s) => s.discard);
  const refine = useMapEdit((s) => s.refine);
  const drafting = useMapEdit((s) => s.drafting);
  const stop = useMapEdit((s) => s.stop);
  const error = useMapEdit((s) => s.error);
  const applying = useMapEdit((s) => s.applying);
  const graph = useApp((s) => s.graph);
  const [feedback, setFeedback] = useState('');
  const dictation = useDictation(feedback, setFeedback);

  const plan = proposal?.plan;
  const out = useMemo(() => (plan ? leftOut(plan, leaveOut) : new Set<string>()), [plan, leaveOut]);
  const kept = useMemo(() => (plan ? trimPlan(plan, leaveOut) : null), [plan, leaveOut]);
  if (!proposal || !plan || !kept) return null;

  const domainName = (id: string) => plan.domains.find((d) => d.id === id)?.name ?? graph?.domains.find((d) => d.id === id)?.name ?? id;
  const clusterName = (id: string) => plan.clusters.find((c) => c.id === id)?.name ?? graph?.clusters.find((c) => c.id === id)?.name ?? id;
  const clusterDomain = (id: string) => plan.clusters.find((c) => c.id === id)?.domainId ?? graph?.clusters.find((c) => c.id === id)?.domainId ?? '';

  // Topics grouped by cluster; new clusters first, under their (possibly new) domain.
  const groups = new Map<string, PlanTopic[]>();
  for (const t of plan.topics) groups.set(t.clusterId, [...(groups.get(t.clusterId) ?? []), t]);
  const order = [...groups.keys()].sort((a, b) => Number(plan.clusters.some((c) => c.id === b)) - Number(plan.clusters.some((c) => c.id === a)));
  const byDomain = new Map<string, string[]>();
  for (const clusterId of order) byDomain.set(clusterDomain(clusterId), [...(byDomain.get(clusterDomain(clusterId)) ?? []), clusterId]);
  const domainOrder = [...new Set([...plan.domains.map((d) => d.id), ...byDomain.keys()])];
  const total = kept.topics.length + kept.updates.length + kept.moves.length + kept.renames.length + (kept.course?.existing.length ?? 0) + (kept.topics.length === 0 ? kept.edges.length : 0);
  const nothing = total === 0 && !plan.about;
  const courseSize = kept.course ? courseTopicIds(kept).length : 0;
  const title = proposal.origin === 'build' ? `${kept.topics.length} topics in ${kept.clusters.length} clusters` : kept.course ? `${courseSize} topics: ${kept.topics.length} new, ${courseSize - kept.topics.length} already on your map` : describePlan(kept);
  const markCount = Object.keys(marks).length;

  const send = async () => {
    const text = (await dictation.settle()).trim();
    if (!text) return;
    if (await refine(text)) setFeedback('');
  };

  return (
    <aside className="panel proposal" data-entry="card" aria-label="Proposed change">
      <div className="panel-bar">
        <p className="panel-place mono">
          {ORIGIN[proposal.origin]}
          {proposal.sources.length > 0 && ` · ${proposal.sources.map((s) => s.name).join(', ')}`}
        </p>
        <div className="panel-tools">
          <button className="text-button" onClick={() => void discard()} disabled={Boolean(drafting)}>
            Discard
          </button>
        </div>
      </div>

      <div className="panel-scroll">
        <header className="panel-head">
          {plan.course && <p className="proposal-course mono">Course · {plan.course.title}</p>}
          <h1 className="panel-title">{proposal.origin === 'build' ? `Your first map: ${title}` : title}</h1>
          {plan.summary && plan.summary !== describePlan(plan) && <p className="panel-summary">
              <MathText text={plan.summary} />
            </p>}
          {/* S-183: the exams found in the materials, each with how many topics it covers. */}
          {(kept.course?.exams ?? []).length > 0 && (
            <ul className="proposal-exams">
              {kept.course!.exams.map((e) => (
                <li key={e.title}>
                  <span>{e.title}</span>
                  {e.date && <span className="mono">{new Date(`${e.date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>}
                  <span className="mono" title={e.scope || undefined}>
                    {(e.topicIds.length || courseSize)} topics
                  </span>
                </li>
              ))}
            </ul>
          )}
        </header>

        {domainOrder.map((domainId) => {
          const isNewDomain = plan.domains.some((d) => d.id === domainId);
          return (
            <section key={domainId}>
              {isNewDomain ? (
                <ul className="changes">
                  <Change id={keyOf.domain(domainId)} title={domainName(domainId)} note="new domain" out={out.has(keyOf.domain(domainId))} onToggle={toggle} />
                </ul>
              ) : (
                <h2 className="panel-h">{domainName(domainId)}</h2>
              )}
              {(byDomain.get(domainId) ?? []).map((clusterId) => {
                const isNew = plan.clusters.some((c) => c.id === clusterId);
                return (
                  <ul className="changes" key={clusterId}>
                    {isNew ? (
                      <Change id={keyOf.cluster(clusterId)} title={clusterName(clusterId)} note={`new cluster · ${groups.get(clusterId)!.length} ${groups.get(clusterId)!.length === 1 ? 'topic' : 'topics'}`} out={out.has(keyOf.cluster(clusterId))} onToggle={toggle} />
                    ) : (
                      <li className="change-group">{clusterName(clusterId)}</li>
                    )}
                    {groups.get(clusterId)!.map((t) => (
                      <Change key={t.id} id={keyOf.topic(t.id)} title={t.title} note={guess(t)} sub out={out.has(keyOf.topic(t.id))} onToggle={toggle} mark={marks[keyOf.topic(t.id)]} onMark={mark} />
                    ))}
                  </ul>
                );
              })}
            </section>
          );
        })}

        {plan.course && plan.course.existing.length > 0 && (
          <section>
            <h2 className="panel-h">Already on your map, now in the course</h2>
            <ul className="changes">
              {plan.course.existing.map((e) => (
                <Change key={e.topicId} id={keyOf.covers(e.topicId)} title={e.title} note={LEVEL_NAMES[graph?.mastery[e.topicId]?.level ?? 0]} out={out.has(keyOf.covers(e.topicId))} onToggle={toggle} />
              ))}
            </ul>
          </section>
        )}

        {plan.updates.length > 0 && (
          <section>
            <h2 className="panel-h">Adds to what is there</h2>
            <ul className="changes">
              {plan.updates.map((u) => {
                const notes = [u.objectives?.length ? `+${u.objectives.length} ${u.objectives.length === 1 ? 'objective' : 'objectives'}` : '', u.interest ? 'you want this' : '', u.level !== undefined ? `guess: ${LEVEL_NAMES[u.level]}` : '', u.summary ? 'new summary' : ''].filter(Boolean);
                return <Change key={u.topicId} id={keyOf.update(u.topicId)} title={u.title} note={notes.join(' · ')} out={out.has(keyOf.update(u.topicId))} onToggle={toggle} mark={marks[keyOf.update(u.topicId)]} onMark={mark} />;
              })}
            </ul>
          </section>
        )}

        {plan.moves.length > 0 && (
          <section>
            <h2 className="panel-h">Moves</h2>
            <ul className="changes">
              {plan.moves.map((m) => (
                <Change key={m.id} id={keyOf.move(m.id)} title={`${m.name} → ${m.toName}`} note={m.kind === 'cluster' ? 'cluster' : 'topic'} out={out.has(keyOf.move(m.id))} onToggle={toggle} />
              ))}
            </ul>
          </section>
        )}

        {plan.renames.length > 0 && (
          <section>
            <h2 className="panel-h">Renames</h2>
            <ul className="changes">
              {plan.renames.map((r) => (
                <Change key={r.id} id={keyOf.rename(r.id)} title={`${r.from} → ${r.to}`} note={r.kind} out={out.has(keyOf.rename(r.id))} onToggle={toggle} />
              ))}
            </ul>
          </section>
        )}

        {plan.issues.length > 0 && (
          <section className="proposal-issues">
            <h2 className="panel-h">Left out</h2>
            <ul>
              {plan.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="panel-foot proposal-foot">
        <Rounds rounds={proposal.rounds} now={title} />
        {drafting ? (
          <DraftProgress drafting={drafting} onStop={stop} />
        ) : (
          <form
            className="refine"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder={dictation.listening ? 'Listening…' : proposal.rounds.length ? 'Anything else to change?' : 'Change it in words: fewer topics, I know X…'} aria-label="What to change in the proposal" />
            <MicButton dictation={dictation} />
            <button type="submit" className="text-button" disabled={!feedback.trim()}>
              Redraft
            </button>
          </form>
        )}
        {error && <p className="dialog-error">{error}</p>}
        <p className="proposal-hint">
          {markCount > 0
            ? `${markCount} marked: what you know starts at Solid.`
            : proposal.origin === 'build'
              ? 'The levels are estimates. Point at a topic to mark Know it or New to me, or Remove it; or say what to change.'
              : 'Point at a topic to mark Know it or New to me, or Remove it; or say what to change.'}
        </p>
        <button className="btn btn-primary" onClick={() => void applyAndShow(apply)} disabled={nothing || applying || Boolean(drafting)}>
          Apply
        </button>
      </div>
    </aside>
  );
}

async function applyAndShow(apply: () => Promise<Applied | null>) {
  const applied = await apply();
  if (!applied) return;
  const app = useApp.getState();
  await app.loadGraph();
  // A ghost topic that was selected is real now, or gone.
  if (app.topicId && !app.graph?.topics.some((t) => t.id === app.topicId)) app.select(null);
  // One Undo (R2 friction 6): on the Where to start card when it shows, else on the toast.
  // The Where to start card says what was done and holds Undo; a toast only when there is no card.
  if (applied.added + applied.updated === 0) app.showToast(applied.label, { undoId: applied.undoId });
}

/** After a change is applied: where to start, ranked, with one click into a session. */
export function StartHere() {
  const applied = useMapEdit((s) => s.applied);
  const dismiss = useMapEdit((s) => s.dismissApplied);
  const learnTopic = useApp((s) => s.learnTopic);
  const undo = useApp((s) => s.undo);
  if (!applied) return null;
  const first = applied.start[0];
  const start = (topicId: string, level: number) => {
    dismiss();
    learnTopic(topicId, 'learn', level);
  };

  return (
    <aside className="panel proposal start-here" data-entry="card" aria-label="Where to start">
      <div className="panel-bar">
        {/* What was done, in the past tense; the list below is where to begin, not what was added. */}
        <p className="panel-place mono" title={applied.label}>
          {applied.added > 0 ? `${applied.added} ${applied.added === 1 ? 'topic' : 'topics'} added` : 'Your map is updated'}
        </p>
      </div>
      <div className="panel-scroll">
        <header className="panel-head">
          <h1 className="panel-title">Where to start</h1>
          {!first && <p className="panel-summary">Nothing added is ready yet; Today leads you to what it needs first.</p>}
        </header>
        {first && (
          <ol className="start-list">
            {applied.start.slice(0, 3).map((item, i) => (
              <li key={item.topicId}>
                <button className="start-item" onClick={() => start(item.topicId, item.targetLevel)} title={`${item.where} · to ${LEVEL_NAMES[item.targetLevel]}. ${item.reasons.join(' · ')}`}>
                  <span className="start-rank mono">{i + 1}</span>
                  <span className="start-title">{item.title}</span>
                  <span className="start-where mono">{item.where.split(' / ').at(-1)}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="panel-foot proposal-foot start-foot">
        {first && (
          <button className="btn btn-primary" onClick={() => start(first.topicId, first.targetLevel)}>
            Start
          </button>
        )}
        {/* The one filled button; the rest are icons, named on hover (S-186 review). */}
        <span className="start-icons">
          {applied.courseId && <IconButton name="map" label="Show the course" title="Show the course on the map" onClick={() => useApp.getState().setScope({ kind: 'course', id: applied.courseId! })} />}
          <IconButton
            name="undo"
            label="Undo"
            title="Undo: take back what was just added"
            onClick={() => {
              dismiss();
              void undo(applied.undoId);
            }}
          />
          <IconButton name="close" label="Done" title="Done" onClick={dismiss} />
        </span>
      </div>
    </aside>
  );
}

