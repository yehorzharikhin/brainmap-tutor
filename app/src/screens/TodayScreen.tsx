import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { examName, friendlyDate } from '../lib/dates';
import { Icon } from '../components/Icon';
import { LevelMark } from '../components/LevelMark';
import { ReviewSheet } from '../components/ReviewSheet';
import { api, type GoalPath, type GraphView, type InboxItem, type TodayItem, type TodayView } from '../lib/api';
import { formatHours, levelLabel } from '../lib/format';
import { useApp } from '../lib/store';
import { useWalk, walkProgress } from '../lib/walk';

type Item = TodayItem | TodayView['more'][number];

/** The pick and the rows under it, about ten in all (S-208); keys 1 to 9 start the first nine. */
const PICKS = 10;

const isReview = (item: Item) => 'kind' in item && item.kind === 'review';
const stepOf = (item: Item) => (isReview(item) ? 'Review' : `${levelLabel(Math.max(0, item.targetLevel - 1))} to ${levelLabel(item.targetLevel)}`);
const timeOf = (item: Item) => (isReview(item) ? '10 min' : formatHours(item.hours));

/** Reasons without the trailing time, as one plain sentence. */
function whyOf(item: Item): string {
  const reasons = item.reasons.slice(0, -1).map((r) => r.replace(/^On path to /, 'on the way to '));
  if (reasons.length === 0) return 'A good next step from where you are.';
  const text = reasons.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * The route to a goal as an elevation profile: the ground already covered is
 * hatched, the next session is the accent leg, and the rest is pencilled in.
 */
function Route({ path, nextId }: { path: GoalPath; nextId: string }) {
  // S-149: a slim profile, a third of the height it had.
  const W = 760;
  const base = 46;
  const legs = path.steps.slice(0, 9);
  if (legs.length === 0) return null;
  const ahead = legs.reduce((s, l) => s + l.hours, 0);
  const done = Math.min(ahead * 1.4, path.progress >= 1 ? 0 : (path.hoursRemaining * path.progress) / Math.max(0.05, 1 - path.progress));
  const total = done + ahead;
  const x = (h: number) => (h / total) * W;
  // Each leg climbs by its own amount, so the line reads as ground, not a ramp.
  const gains = legs.map((l, i) => 0.5 + ((l.topicId.length * 7 + i * 13) % 10) / 9 + Math.sqrt(l.hours) * 0.3);
  const climb = gains.reduce((a, b) => a + b, 0) + (done > 0 ? 1.6 : 0);
  const rise = (g: number) => (g / climb) * (base - 8);
  const points: Array<[number, number]> = [[0, base - 4]];
  let h = 0;
  let y = base - 4;
  if (done > 0) {
    h = done;
    y -= rise(1.6);
    points.push([x(h * 0.45), base - 4 - rise(0.5)], [x(h), y]);
  }
  const cut = points.length - 1;
  const index = Math.max(0, legs.findIndex((l) => l.topicId === nextId));
  legs.forEach((l, i) => {
    h += l.hours;
    y -= rise(gains[i]!);
    points.push([x(h), y]);
  });
  const line = (list: Array<[number, number]>) => list.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
  const here = points[cut]!;
  const leg = [points[cut + index]!, points[cut + index + 1]!];

  return (
    <figure className="route">
      <svg viewBox={`0 0 ${W} ${base + 24}`} role="img" aria-label={`Route to ${path.goal.title}`}>
        <defs>
          <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <path d="M0 0v5" className="route-hatch" />
          </pattern>
        </defs>
        {done > 0 && <path d={`${line(points.slice(0, cut + 1))} V${base} H0 Z`} fill="url(#hatch)" />}
        <path className="route-done" d={line(points.slice(0, cut + 1))} />
        <path className="route-ahead" d={line(points.slice(cut))} />
        <path className="route-next" d={line(leg)} />
        <path className="route-base" d={`M0 ${base + 0.5}H${W}`} />
        {points.slice(cut).map(([px], i) => (
          <path key={i} className="route-base" d={`M${Math.min(W - 0.5, px).toFixed(1)} ${base}v4`} />
        ))}
        <circle className="route-here" cx={here[0]} cy={here[1]} r="4" />
        <text className="route-label" x="0" y={base + 19}>
          {path.progress > 0 ? `${Math.round(path.progress * 100)}% there` : 'You start here'}
        </text>
        <text className="route-label" x={W} y={base + 19} textAnchor="end">
          {formatHours(path.hoursRemaining)} to go · {path.goal.title}
        </text>
      </svg>
      {/* On a phone the drawing shrinks and its two labels with it (under 5 px): there they are text below it (phone.css). */}
      <figcaption className="route-cap">
        <span>{path.progress > 0 ? `${Math.round(path.progress * 100)}% there` : 'You start here'}</span>
        <span>
          {formatHours(path.hoursRemaining)} to go · {path.goal.title}
        </span>
      </figcaption>
    </figure>
  );
}

const shortDay = friendlyDate;
const readyOf = (graph: GraphView, ids: string[]) => ids.filter((id) => (graph.mastery[id]?.level ?? 0) >= 2).length;

/** S-144: today against the daily goal, the last seven days as bars against it, and the streak. */
function Goal({ today }: { today: TodayView }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest('.tdy-streak')) && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  const goal = Math.max(1, today.xp.goal);
  const days = today.time.days ?? [];
  const top = Math.max(goal, ...days.map((d) => d.minutes));
  const week = today.time.weekMinutes;
  return (
    <section className="tdy-goal" aria-label="Your time">
      <div className="tdy-goal-now">
        <p className="tdy-goal-big mono">
          {today.xp.today}
          <small> / {today.xp.goal} min</small>
        </p>
        <i className="tdy-goal-line" aria-hidden="true">
          <b style={{ width: `${Math.min(100, (today.xp.today / goal) * 100)}%` }} data-met={today.xp.today >= goal || undefined} />
        </i>
        <p className="tdy-goal-word">Today</p>
      </div>
      <div className="tdy-goal-week" title={`This week: ${week >= 60 ? `${Math.floor(week / 60)} h ${week % 60} min` : `${week} min`}. The line is your daily goal; change it in Settings.`}>
        <div className="tdy-week" aria-hidden="true">
          <i className="tdy-week-goal" style={{ bottom: `${(goal / top) * 100}%` }} />
          {days.map((d) => (
            <span key={d.date} data-met={d.minutes >= goal || undefined} data-none={d.minutes === 0 || undefined} style={{ height: `${Math.max(4, (d.minutes / top) * 100)}%` }} />
          ))}
        </div>
        <p className="tdy-goal-word">
          Week <span className="mono">{week >= 60 ? `${Math.floor(week / 60)}:${String(week % 60).padStart(2, '0')} h` : `${week} min`}</span>
        </p>
      </div>
      {/* S-208: the calendar shows while the streak is pointed at and stays when clicked; it lies over the page, so nothing moves. */}
      <div className="tdy-streak" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <button className="tdy-goal-streak" aria-expanded={open || hover} onClick={() => setOpen(!open)}>
          <span className="tdy-goal-big mono">{today.streak}</span>
          <span className="tdy-goal-word">{today.streak === 1 ? 'Day in a row' : 'Days in a row'}</span>
        </button>
        {(open || hover) && <StreakCalendar history={today.time.history ?? []} goal={goal} />}
      </div>
    </section>
  );
}

/** S-174: whole weeks, Monday first, the current one last; a filled square is a day the goal was met. */
function StreakCalendar({ history, goal }: { history: { date: string; minutes: number }[]; goal: number }) {
  if (history.length === 0) return null;
  const weekday = (iso: string) => (new Date(`${iso}T12:00:00`).getDay() + 6) % 7;
  // Start on the Monday four weeks before this week's, so every row is a whole week.
  const last = history.length - 1;
  const from = Math.max(0, last - weekday(history[last]!.date) - 28);
  const days = history.slice(from);
  const met = days.filter((d) => d.minutes >= goal).length;
  return (
    <div className="tdy-cal-card">
      <div className="tdy-cal" role="img" aria-label={`Goal met on ${met} of the last ${days.length} days`}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <b key={i} aria-hidden="true">
            {d}
          </b>
        ))}
        {days.map((d, i) => (
          <span
            key={d.date}
            data-met={d.minutes >= goal || undefined}
            data-some={(d.minutes > 0 && d.minutes < goal) || undefined}
            data-today={i === days.length - 1 || undefined}
            title={`${shortDay(d.date)}: ${d.minutes} min`}
          />
        ))}
      </div>
      {/* The three marks, said once (R2b). */}
      <p className="tdy-cal-key" aria-hidden="true">
        <span className="tdy-cal"><span data-met /></span> goal met
        <span className="tdy-cal"><span data-some /></span> some
        <span className="tdy-cal"><span /></span> none
      </p>
    </div>
  );
}

export function TodayScreen() {
  const graph = useApp((s) => s.graph);
  const select = useApp((s) => s.select);
  const showToast = useApp((s) => s.showToast);
  const edit = useApp((s) => s.edit);
  const launch = useApp((s) => s.launch);
  const learnTopic = useApp((s) => s.learnTopic);
  const session = useApp((s) => s.session);
  const walk = useWalk((s) => s.walk);
  const [today, setToday] = useState<TodayView | null>(null);
  const [failed, setFailed] = useState(false);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [path, setPath] = useState<GoalPath | null>(null);
  const [reviews, setReviews] = useState(false);
  const [allRegions, setAllRegions] = useState(false);
  const [weakHover, setWeakHover] = useState(false);
  const [weakPinned, setWeakPinned] = useState(false);
  const weak = weakHover || weakPinned;

  const load = useCallback(() => {
    api
      .today()
      .then((t) => {
        setToday(t);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load, graph?.generatedAt, session]);

  const inboxCount = today?.inboxCount ?? 0;
  const courses = graph?.courses ?? [];
  const showCourse = (id: string) => {
    useApp.getState().setScope({ kind: 'course', id });
    useApp.getState().navigate('graph');
  };

  useEffect(() => {
    if (inboxCount === 0) setInbox([]);
    else void api.inbox().then(setInbox).catch(() => {});
  }, [inboxCount, graph?.generatedAt]);

  // Reviews wait behind their own button (S-146); the picks are things to learn.
  const picks = useMemo(() => [...(today?.items ?? []).filter((i) => !isReview(i)), ...(today?.more ?? [])], [today]);
  const lead = picks[0];
  const goalId = lead && 'goalId' in lead ? lead.goalId : (today?.goals[0]?.id ?? null);
  useEffect(() => {
    if (!goalId) setPath(null);
    else void api.goalPath(goalId).then(setPath).catch(() => setPath(null));
  }, [goalId, graph?.generatedAt]);

  const start = useCallback((item: Item) => launch(isReview(item) ? 'review' : 'learn', item.topicId, item.targetLevel), [launch]);
  const skip = useCallback(
    async (item: Item) => {
      await api.skip(item.topicId);
      showToast(`${item.title} set aside for now`);
      load();
    },
    [load, showToast],
  );
  // "I know this": the level this suggestion was aiming for is recorded as known.
  const know = useCallback((item: Item) => void edit(() => api.setLevel(item.topicId, item.targetLevel)), [edit]);

  // Keys 1-9 start a pick. The listener is registered once and reads the latest card through a ref.
  const latest = useRef({ picks, start });
  latest.current = { picks, start };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if ((event.target as HTMLElement).closest('input, textarea, select, [cmdk-root], [role="dialog"]')) return;
      const item = /^[1-9]$/.test(event.key) ? latest.current.picks.slice(0, PICKS)[Number(event.key) - 1] : undefined;
      if (item) void latest.current.start(item);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!today) {
    return (
      <main className="tdy">
        <p className="screen-note" role={failed ? 'alert' : 'status'}>{failed ? 'Today could not be loaded. Check that Brain is still running.' : 'Choosing what to learn…'}</p>
      </main>
    );
  }

  // S-173: instead of the date, the next exam when there is one.
  // The learner's own calendar day, not UTC's (R2b: the evening showed one day too few).
  const todayIso = new Date().toLocaleDateString('en-CA');
  const upcoming = courses
    .flatMap((c) => c.exams.filter((e) => e.date && e.date >= todayIso && !e.result).map((e) => ({ ...e, course: c.title })))
    .sort((a, b) => a.date!.localeCompare(b.date!))[0];
  const daysTo = upcoming ? Math.round((Date.parse(`${upcoming.date}T12:00:00`) - Date.parse(`${todayIso}T12:00:00`)) / 86_400_000) : 0;
  // One pick, then a few more (S-145, S-175).
  const rest = picks.slice(1, PICKS);
  const walking = walk ? walkProgress(walk, graph) : null;

  /** One calm row. Its actions appear when it is pointed at or focused. */
  const row = (item: Item, key?: number) => (
    <li key={item.topicId} className="tdy-row" data-card>
      <button id={`tdy-row-${item.topicId}`} className="tdy-row-title" onClick={() => select(item.topicId, { fly: true })} title={`${item.clusterName}. Show on the map`}>
        {item.title}
      </button>
      <span className="tdy-row-where">{item.clusterName}</span>
      <span className="tdy-row-step">{stepOf(item)}</span>
      <span className="tdy-row-acts">
        {/* Every row has the same three words: each is described by its row's topic for a screen reader. */}
        <button className="text-button" aria-describedby={`tdy-row-${item.topicId}`} aria-keyshortcuts={key !== undefined ? String(key) : undefined} onClick={() => void start(item)}>
          Start{key !== undefined && <kbd aria-hidden="true">{key}</kbd>}
        </button>
        <button className="text-button" aria-describedby={`tdy-row-${item.topicId}`} onClick={() => know(item)}>
          Know it
        </button>
        <button className="text-button" aria-describedby={`tdy-row-${item.topicId}`} onClick={() => void skip(item)}>
          Skip
        </button>
      </span>
      <span className="mono tdy-row-time">{timeOf(item)}</span>
    </li>
  );

  return (
    <main className="tdy">
      <div className="tdy-main">
        {upcoming && (
          <p className="tdy-exam-next" title={`${upcoming.course}, ${friendlyDate(upcoming.date!)}`}>
            {examName(upcoming.course, upcoming.title)} {daysTo === 0 ? 'today' : daysTo === 1 ? 'tomorrow' : <>in <span className="mono">{daysTo}</span> days</>}
          </p>
        )}

        {walk && walking && (
          <p className="tdy-session tdy-walk">
            <Icon name="map" size={14} />
            {/* S-249: the line itself goes back to the walk; no separate Continue. */}
            <button className="tdy-walk-go" onClick={() => useWalk.getState().next(null)} title="Go on where you left off">
              {walk.mode === 'review' ? 'Studying for' : walk.kind === 'exam' ? 'Preparing for' : 'Learning'} {walk.title}
            </button>
            <span className="mono">
              {walking.done}/{walking.total}
            </span>
            {walk.kind !== 'exam' && (
              <button className="text-button" onClick={() => useWalk.getState().stop()}>
                Stop
              </button>
            )}
          </p>
        )}

        {!lead ? (
          <h1 className="tdy-title">Nothing is ready to learn yet.</h1>
        ) : (
          <article className="tdy-lead">
            <h1 className="tdy-title">
              <button onClick={() => select(lead.topicId, { fly: true })} title="Show on the map">
                {lead.title}
              </button>
            </h1>
            <p className="tdy-why">{whyOf(lead)}</p>
            {/* S-208: where it is and how long, as one even line; the step it takes after it, with its marks. */}
            <p className="tdy-facts">
              <span>{lead.clusterName}</span>
              <span className="tdy-facts-time">{timeOf(lead)}</span>
              <span>{stepOf(lead)}</span>
            </p>
            <div className="tdy-do">
              {/* S-249: one name whether a session is open or not; it goes on with an open one. */}
              <button className="btn btn-primary btn-large" onClick={() => void start(lead)}>
                Start session
              </button>
              <button className="text-button" onClick={() => know(lead)}>
                I know this
              </button>
            </div>
          </article>
        )}

        {path && lead && <Route path={path} nextId={lead.topicId} />}

        {rest.length > 0 && <ol className="tdy-rows tdy-card">{rest.map((item, i) => row(item, i + 2 <= 9 ? i + 2 : undefined))}</ol>}

        {today.reviewCount > 0 && (
          <p className="reviews-due">
            <button className="text-button" onClick={() => setReviews(true)} title="A review is about ten minutes: questions, one problem, no re-teaching">
              Review topics
              <span className="mono">{today.reviewCount}</span>
            </button>
          </p>
        )}
      </div>

      <aside className="tdy-side" aria-label="Overview">
        <Goal today={today} />

        {graph && courses.length > 0 && (
          <section className="tdy-block tdy-courses">
            <h2>Courses</h2>
            <ul className="tdy-list">
              {courses.map((c) => (
                <li key={c.id}>
                  <span className="tdy-course">
                    <button className="link" onClick={() => showCourse(c.id)} title="Show on the map">
                      {c.title}
                    </button>
                    <span className="mono" title="Topics at Solid or above">
                      {readyOf(graph, c.topicIds)}/{c.topicIds.length}
                    </span>
                  </span>
                  {c.exams.map((e) => (
                    <span key={e.id} className="tdy-exam" data-sat={Boolean(e.result) || undefined}>
                      <span id={`tdy-exam-${e.id}`}>{e.title}</span>
                      {e.result ? <span className="exam-result">{e.result}</span> : e.date && <span className="exam-date">{shortDay(e.date)}</span>}
                      {!e.result && (
                        <span className="mono" title="Its topics at Solid or above">
                          {readyOf(graph, e.topicIds)}/{e.topicIds.length}
                        </span>
                      )}
                      <button className="text-button" aria-describedby={`tdy-exam-${e.id}`} disabled={e.topicIds.length === 0} onClick={() => useWalk.getState().openExam(e.id, { start: true })} title="Walks you through this exam's topics, one after another">
                        Prepare
                      </button>
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* S-208: no numbers: one bar per region, the part you know filled, the part you know well darker. */}
        <section className="tdy-block tdy-regions">
          <h2>Known by region</h2>
          <ul>
            {(allRegions ? today.domains : [...today.domains].sort((x, y) => (y.total - (y.levels[0] ?? 0)) / (y.total || 1) - (x.total - (x.levels[0] ?? 0)) / (x.total || 1)).slice(0, 5)).map((d) => {
              const known = d.total - (d.levels[0] ?? 0);
              const well = (d.levels[2] ?? 0) + (d.levels[3] ?? 0);
              return (
                <li key={d.id} title={`${known} of ${d.total} topics known, ${well} of them well`}>
                  <span>{d.name}</span>
                  <span className="tdy-bar" aria-hidden="true">
                    <i data-step="2" style={{ width: `${d.total ? (well / d.total) * 100 : 0}%` }} />
                    <i data-step="1" style={{ width: `${d.total ? ((known - well) / d.total) * 100 : 0}%` }} />
                  </span>
                  <span className="visually-hidden">
                    {known} of {d.total} topics known, {well} of them well
                  </span>
                </li>
              );
            })}
          </ul>
          {today.domains.length > 5 && (
            <button className="text-button tdy-add" aria-expanded={allRegions} onClick={() => setAllRegions(!allRegions)}>
              {allRegions ? 'Fewer' : `All ${today.domains.length}`}
            </button>
          )}
        </section>

        {today.foundations.length > 0 && (
          <section className="tdy-block tdy-found" onMouseEnter={() => setWeakHover(true)} onMouseLeave={() => setWeakHover(false)}>
            <h2>
              <button className="text-button tdy-fold" aria-expanded={weak} onClick={() => setWeakPinned(!weakPinned)} title="Basics that hold back the most topics. Click to keep the list open">
                Foundations <span className="mono">{today.foundations.length}</span>
              </button>
            </h2>
            <ul className="tdy-list" hidden={!weak}>
              {today.foundations.map((g) => (
                <li key={g.topicId}>
                  <button className="link" onClick={() => select(g.topicId, { fly: true })} title={`${g.holdsBack} ${g.holdsBack === 1 ? 'topic builds' : 'topics build'} on this. Show on the map`}>
                    {g.title}
                  </button>
                  {/* S-179: what it needs, in the level marks, instead of a bare count. */}
                  <span className="tdy-need" title={g.kind === 'fading' ? 'Due for a review' : `${levelLabel(g.haveLevel)} now, ${levelLabel(g.neededLevel)} needed`} aria-label={g.kind === 'fading' ? 'Due for a review' : `${levelLabel(g.haveLevel)}, needs ${levelLabel(g.neededLevel)}`}>
                    {g.kind === 'fading' ? (
                      'Review'
                    ) : (
                      <>
                        <LevelMark level={g.haveLevel} size={15} />
                        <span aria-hidden="true">→</span>
                        <LevelMark level={g.neededLevel} size={15} />
                        {levelLabel(g.neededLevel)}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {inbox.length > 0 && (
          <section className="tdy-block">
            <h2>
              Inbox <span className="mono">{inbox.length}</span>
            </h2>
            <ul className="tdy-list">
              {inbox.slice(0, 4).map((item) => (
                <li key={item.id}>{item.text}</li>
              ))}
            </ul>
          </section>
        )}
      </aside>

      {reviews && <ReviewSheet onClose={() => setReviews(false)} />}
    </main>
  );
}
