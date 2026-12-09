import { useMemo, useRef, type KeyboardEvent } from 'react';
import { IconButton } from '../components/Icon';
import { MapCourses } from '../components/MapCourses';
import { MapKey } from '../components/MapKey';
import { ProposalPanel, StartHere } from '../components/ProposalPanel';
import { TopicPanel } from '../components/TopicPanel';
import { GraphCanvas, type GraphHandle } from '../graph/GraphCanvas';
import { api, type GraphView } from '../lib/api';
import { previewGraph, useMapEdit } from '../lib/mapedit';
import { useApp, type Lens } from '../lib/store';

/** The three views (S-130), each named for what it shows; the question it answers is on hover (S-187). */
const VIEWS: Array<{ id: Lens; label: string }> = [
  { id: 'mastery', label: 'Known' },
  { id: 'frontier', label: 'Next' },
  { id: 'foundations', label: 'Foundations' },
];

export function GraphScreen() {
  const graph = useApp((s) => s.graph);
  const error = useApp((s) => s.error);
  const lens = useApp((s) => s.lens);
  const setLens = useApp((s) => s.setLens);
  const scope = useApp((s) => s.scope);
  const highlight = useApp((s) => s.highlight);
  const panelOpen = useApp((s) => s.topicId !== null && s.entry);
  const handle = useRef<GraphHandle>(null);
  const proposal = useMapEdit((s) => s.proposal);
  const leaveOut = useMapEdit((s) => s.leaveOut);
  const applied = useMapEdit((s) => s.applied);
  const preview = useMemo(() => (graph && proposal ? previewGraph(graph, proposal.plan, leaveOut) : null), [graph, proposal, leaveOut]);

  if (!graph) {
    return (
      <main className="graph-screen">
        <p className="screen-note" role={error ? 'alert' : 'status'}>{error ? `The map could not be loaded: ${error}` : 'Drawing the map…'}</p>
      </main>
    );
  }

  const ready = Object.keys(graph.frontier).length;
  // While a change is previewed, the counts are of what would be on the map.
  const known = Object.values((preview?.graph ?? graph).mastery).filter((m) => m.level > 0).length;
  const gaps = Object.keys(graph.gaps).length;
  // S-187: Known counts what you know; Next and Foundations light a handful, so a count says nothing there.
  // S-211: no count on any view; how much is known is what the land shows.
  const counts: Record<Lens, number | null> = { mastery: null, frontier: null, foundations: null };
  void known;
  // Each view answers one question, asked on hover; the map shows the answer.
  const about: Record<Lens, string> = {
    mastery: 'What do I know? Land rises with each level you reach.',
    frontier:
      ready === 0
        ? 'What should I learn next? Nothing is ready yet: mark a topic you know to open the way.'
        : 'What should I learn next? The same picks as on Today, numbered in its order.',
    foundations:
      gaps === 0
        ? 'Which basics matter most? Nothing weak holds you back; lit are the most built-on topics you could firm up.'
        : 'Which basics hold me back? The few weak ones most of the map rests on.',
  };
  const course = scope?.kind === 'course' ? graph.courses?.find((c) => c.id === scope.id) : undefined;
  const pinnedCourse = Boolean(course) && !proposal;
  // A focused domain is named on the map itself, so no caption repeats it; a focused cluster is named
  // beside its actions, which act on it.
  const scopeName = highlight?.label
    ? highlight.label
    : course
        ? // A pinned course is named in My courses; the caption is only for when that is hidden behind a draft.
          proposal
          ? `${course.title} · ${course.topicIds.filter((id) => (graph.mastery[id]?.level ?? 0) >= 2).length} of ${course.topicIds.length} at Solid`
          : undefined
        : scope?.kind === 'region'
          ? graph.clusters.find((c) => c.id === scope.id)?.name
          : undefined;

  const choose = (id: Lens) => {
    if (pinnedCourse) useApp.getState().setScope(null);
    setLens(id);
  };
  // S-303: Left and Right go along the views and round the ends, Home and End to the first and the last; the view
  // changes with the focus, as a click would change it.
  const onViewKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const at = tabs.indexOf(event.target as HTMLButtonElement);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (at < 0 || to === null) return;
    // The key is the tabs' own: the page does not scroll and no shortcut of the app answers it as well.
    event.preventDefault();
    event.stopPropagation();
    const next = (to + tabs.length) % tabs.length;
    choose(VIEWS[next]!.id);
    tabs[next]!.focus();
  };

  return (
    <main className="graph-screen" data-panel={panelOpen ? 'open' : 'closed'}>
      <GraphCanvas graph={preview?.graph ?? graph} ghost={preview?.ghost ?? null} handle={handle} />

      <div className="map-top">
        <div className="views" role="tablist" aria-label="View" onKeyDown={onViewKey}>
          {VIEWS.map((v, i) => {
            // While a course is pinned, Courses is the current view; choosing a view lets the course go.
            const current = lens === v.id && !pinnedCourse;
            // S-303: one stop for Tab, on the view in use (the first while a course is pinned and none is); the arrows do the rest.
            const stop = pinnedCourse ? i === 0 : current;
            return (
              <button
                key={v.id}
                role="tab"
                className="view-tab"
                aria-selected={current}
                tabIndex={stop ? 0 : -1}
                title={about[v.id]}
                onClick={() => choose(v.id)}
              >
                {v.label}
                {counts[v.id] !== null && current && <span className="mono">{counts[v.id]}</span>}
              </button>
            );
          })}
        </div>
        {!proposal && <MapCourses graph={graph} />}
      </div>

      <MapKey fogged={graph.fogged.length} />

      <div className="map-controls">
        {scopeName && (
          <span className="map-scope" aria-live="polite">
            {scopeName}
          </span>
        )}
        {scope?.kind === 'region' && !proposal && <ClusterActions graph={graph} clusterId={scope.id} />}
        <div className="zoomer" role="group" aria-label="Zoom">
          {/* S-211: plus and minus never move: "whole map" appears above them, in room that is always kept. */}
          <IconButton name="fit" label="Whole map" className="zoomer-fit" onClick={() => handle.current?.fit()} />
          <IconButton name="plus" label="Zoom in" onClick={() => handle.current?.zoomBy(1.5)} />
          <IconButton name="minus" label="Zoom out" onClick={() => handle.current?.zoomBy(1 / 1.5)} />
        </div>
      </div>

      {proposal ? <ProposalPanel /> : applied ? <StartHere /> : <TopicPanel />}
    </main>
  );
}

/** How much of a cluster is at Solid or above, 0..1. */
export function clusterCoverage(graph: GraphView, clusterId: string): { share: number; count: number } {
  const topics = graph.topics.filter((t) => t.clusterId === clusterId);
  const known = topics.filter((t) => (graph.mastery[t.id]?.level ?? 0) >= 2).length;
  return { share: topics.length ? known / topics.length : 0, count: topics.length };
}

/** For a focused cluster: move it to another domain (one step, with Undo), or ask for what comes next. */
function ClusterActions({ graph, clusterId }: { graph: GraphView; clusterId: string }) {
  const cluster = graph.clusters.find((c) => c.id === clusterId);
  const edit = useApp((s) => s.edit);
  if (!cluster) return null;
  const { share } = clusterCoverage(graph, clusterId);
  return (
    <span className="cluster-actions">
      <button className="text-button" onClick={() => useMapEdit.getState().openComposer('grow', { id: cluster.id, name: cluster.name })} title={share >= 0.8 ? 'You know most of this cluster' : 'Ask your model for the next topics here'}>
        {share >= 0.8 ? (
          <>
            {/* The long line ran under the map key and the zoom on a phone (S-307): the short one stands there. */}
            <span className="cluster-next-long">Nearly all known: what comes next?</span>
            <span className="cluster-next-short">What comes next?</span>
          </>
        ) : (
          'What comes next'
        )}
      </button>
      <label className="move-to">
        <span className="visually-hidden">Move {cluster.name} to another domain</span>
        <select
          value=""
          onChange={(e) => {
            const domainId = e.target.value;
            if (domainId) void edit(() => api.moveCluster(cluster.id, domainId));
          }}
        >
          <option value="">Move to…</option>
          {graph.domains
            .filter((d) => d.id !== cluster.domainId)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
        </select>
      </label>
    </span>
  );
}
