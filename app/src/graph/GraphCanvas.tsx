import { forceCollide } from 'd3-force';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import { api, keepSampleLayout, type GraphView } from '../lib/api';
import type { Ghost } from '../lib/mapedit';
import { LevelMark } from '../components/LevelMark';
import { formatHours, levelLabel } from '../lib/format';
import { useApp, type MapScope } from '../lib/store';
import { readPalette } from '../lib/theme';
import { useScene } from '../scenes/host';
import { calm, flyCamera, followRate, groupStep, levelCharge, nearOnly, planDrop, regionForce, restOf, restoreTopics, separateTopics, slideTo, type DropPlan } from './forces';
import { buildModel, domainBounds, mostKnownDomain, ROUTE_CAP, routesOf, strayed, type GDomain, type GLink, type GNode, type GraphModel, type GRegion } from './model';
import {
  detailAt,
  emphasis,
  Lettering,
  makeGlow,
  NARROW,
  paintHitArea,
  paintNode,
  paintCourseThread,
  paintFoundationLines,
  paintRegions,
  paintGhosts,
  paintRoutes,
  paintSecondaryLinks,
  regionAt,
  type Frame,
} from './paint';

export interface GraphHandle {
  zoomBy(factor: number): void;
  fit(): void;
}

interface Props {
  graph: GraphView;
  handle?: Ref<GraphHandle>;
  /** A proposed change being previewed: its parts are drawn as ghosts and the camera goes to them. */
  ghost?: Ghost | null;
  /** S-207: a map to look at only (the example behind "Build your map"): where it settles is kept for the tab, not saved. */
  example?: boolean;
}

type Simulation = ForceGraphMethods<GNode, GLink>;
/** d3 forces expose chainable setters that the library types as a bare function. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tunable = any;

const DOUBLE_CLICK_MS = 340;
const FOCUS_ZOOM = 1.45;
/** How long the camera takes to glide to a clicked topic (S-135). */
const GLIDE_MS = 1150;
const PANEL_WIDTH = 460;
const NO_DATA = { nodes: [], links: [] };

/** Prerequisites of `topicId` that its next level still needs. */
function unmetPrereqs(graph: GraphView, topicId: string): Set<string> {
  const next = Math.min(3, (graph.mastery[topicId]?.level ?? 0) + 1);
  const unmet = new Set<string>();
  for (const e of graph.edges) {
    if (e.type !== 'prereq' || e.to !== topicId) continue;
    if ((e.targetLevel ?? 1) > next) continue;
    if ((graph.mastery[e.from]?.eff ?? 0) < (e.requiredLevel ?? 1)) unmet.add(e.from);
  }
  return unmet;
}

/** Screen boxes of the panels open over the map, relative to it, with a little air. */
function panelBoxes(el: HTMLElement | null): Array<[number, number, number, number]> {
  if (!el) return [];
  const box = el.getBoundingClientRect();
  const out: Array<[number, number, number, number]> = [];
  for (const panel of document.querySelectorAll<HTMLElement>('.graph-screen aside:not(.mapkey), .courses-body')) {
    const r = panel.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    out.push([r.left - box.left - 8, r.top - box.top - 6, r.right - box.left + 8, r.bottom - box.top + 6]);
  }
  return out;
}

/** How long a cluster dropped outside its domain takes to go back, in ms. */
const SPRING_MS = 700;
/** S-211: the heavier a group, the longer its moves take: a small cluster is brisk, a domain glides. */
const weightMs = (regions: GRegion[]) => 22 * Math.sqrt(regions.reduce((sum, r) => sum + r.count, 0));

export function GraphCanvas({ graph, handle, ghost = null, example = false }: Props) {
  const exampleRef = useRef(example);
  exampleRef.current = example;
  const theme = useApp((s) => s.theme);
  const lens = useApp((s) => s.lens);
  const fog = useApp((s) => s.fog);
  const selectedId = useApp((s) => s.topicId);
  const flyTo = useApp((s) => s.flyTo);
  const select = useApp((s) => s.select);
  const showToast = useApp((s) => s.showToast);
  const scope = useApp((s) => s.scope);
  const pointed = useApp((s) => s.pointed);
  const keyOpen = useApp((s) => s.keyOpen);
  const setScope = useApp((s) => s.setScope);
  const highlight = useApp((s) => s.highlight);
  const examPin = useApp((s) => s.examPin);
  const refit = useApp((s) => s.refit);

  const containerRef = useRef<HTMLDivElement>(null);
  /** S-252: the relief is drawn by the GPU on this canvas, under the map's own. */
  const reliefRef = useRef<HTMLCanvasElement>(null);
  /** ADR 0029: an animated scene's layers: a static backdrop and its agents' traces under the points, the main fly-by's body over them. */
  const backRef = useRef<HTMLCanvasElement>(null);
  const underRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const sceneLayers = useMemo(() => ({ back: backRef, under: underRef, top: topRef }), []);
  const scene = useScene(containerRef, sceneLayers, example);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const [groupHint, setGroupHint] = useState<string | null>(null);
  const fgRef = useRef<Simulation | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hover, setHover] = useState<GNode | null>(null);
  const [settled, setSettled] = useState(false);
  // The library lays the graph out as soon as it receives data, so the data is
  // withheld until our own forces are in place.
  const [forcesReady, setForcesReady] = useState(false);

  // --- model: node and region objects are reused across refreshes so the layout never jumps ---
  const modelRef = useRef<GraphModel | null>(null);
  const model = useMemo(() => {
    const next = buildModel(graph, modelRef.current ?? undefined);
    modelRef.current = next;
    return next;
  }, [graph]);

  /** S-252: the topic last dragged (or unpinned): while the simulation settles after it, only topics near it may move. */
  const dragAnchor = useRef<GNode | null>(null);
  // The library restarts its simulation whenever it receives a new data object,
  // so the object only changes when topics or links were added or removed.
  const dataRef = useRef<{ key: string; data: { nodes: GNode[]; links: GLink[] } } | null>(null);
  const data = useMemo(() => {
    const key = `${model.nodes.length}/${model.links.length}/${model.nodes.map((n) => n.id.length).join('')}`;
    if (dataRef.current?.key !== key) {
      dataRef.current = { key, data: { nodes: model.nodes, links: model.links } };
      // New topics (or fewer) let the whole map settle again, not only around the last drag.
      dragAnchor.current = null;
    }
    return dataRef.current.data;
  }, [model]);
  const startedWithLayout = useRef(model.hasLayout).current;

  // --- per-frame drawing state lives in a ref: it changes far more often than React should render ---
  const frame = useRef<Frame | null>(null);
  const lettering = useRef(new Lettering());
  const draggingNode = useRef<GNode | null>(null);
  const paletteName = useApp((s) => s.palette);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const palette = useMemo(() => readPalette(theme), [theme, paletteName]);
  const glow = useMemo(() => makeGlow(palette.accent), [palette]);
  const reducedMotion = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);

  const focusId = hover?.id ?? selectedId;
  const missing = useMemo(() => (focusId ? unmetPrereqs(graph, focusId) : null), [focusId, graph]);
  // A hover draws a few direct neighbours each way; a selected topic shows all of them.
  const routes = useMemo(
    () => (focusId && model.byId.has(focusId) ? routesOf(model, focusId, hover ? ROUTE_CAP : Infinity, missing) : null),
    [focusId, hover, model, missing],
  );
  // What is drawn is also what stays lit and named.
  const focus = useMemo(() => (routes ? new Set([routes.id, ...routes.before, ...routes.after]) : null), [routes]);
  // A25: a course lights its own topics; its clusters are cut out of the veil.
  // S-138, S-139: a course or an exam under the pointer in My courses lights its topics for as long as it is pointed at.
  // S-226: a pinned exam lights its topics as the course card's ticks have them now.
  const pinnedExam = useMemo(() => (examPin ? (graph.courses?.flatMap((c) => c.exams).find((e) => e.id === examPin) ?? null) : null), [examPin, graph.courses]);
  const scopeTopics = useMemo(() => {
    if (highlight) return new Set(highlight.topicIds.filter((id) => model.byId.has(id)));
    if (pinnedExam) return new Set(pinnedExam.topicIds.filter((id) => model.byId.has(id)));
    if (scope?.kind !== 'course') return null;
    const course = graph.courses?.find((c) => c.id === scope.id);
    return course ? new Set(course.topicIds.filter((id) => model.byId.has(id))) : null;
  }, [scope, highlight, pinnedExam, graph.courses, model]);
  const scopeSet = useMemo(() => {
    if (highlight || pinnedExam) return scopeTopics && scopeTopics.size ? new Set([...scopeTopics].map((id) => model.byId.get(id)!.region.id)) : null;
    if (!scope) return null;
    if (scope.kind === 'course') return scopeTopics ? new Set([...scopeTopics].map((id) => model.byId.get(id)!.region.id)) : null;
    if (scope.kind === 'region') return model.regionById.has(scope.id) ? new Set([scope.id]) : null;
    const domain = model.domains.find((d) => d.id === scope.id);
    return domain ? new Set(domain.regions.map((r) => r.id)) : null;
  }, [scope, highlight, pinnedExam, model, scopeTopics]);
  // A small proposal names every new topic; a whole new map is named the usual way, by importance.
  // S-181: a course (pinned or pointed at) names its topics, the 40 that most rests on when it has more.
  const named = useMemo(() => {
    if (scopeTopics && scopeTopics.size > 0) {
      const top = [...scopeTopics]
        .map((id) => model.byId.get(id)!)
        .sort((a, b) => b.importance - a.importance || b.level - a.level)
        .slice(0, 40)
        .map((n) => n.id);
      return new Set([...(focus ?? []), ...top]);
    }
    if (!ghost || ghost.topics.size === 0 || ghost.topics.size > 24) return focus;
    return new Set([...(focus ?? []), ...[...ghost.topics].filter((id) => !ghost.left.has(id)), ...ghost.updated]);
  }, [focus, ghost, scopeTopics, model]);

  const previous = frame.current;
  frame.current = {
    palette,
    lens,
    fog,
    scale: previous?.scale ?? 1,
    detail: previous?.detail ?? 0,
    origin: previous?.origin ?? { x: 0, y: 0 },
    width: size.width,
    height: size.height,
    time: previous?.time ?? 0,
    reducedMotion,
    hoverId: hover?.id ?? null,
    selectedId,
    focus,
    routes,
    scope: scopeSet,
    scopeTopics,
    // S-181: every topic of the course carries a ring, so which ones are in it reads at a glance.
    lit: highlight || pinnedExam || scope?.kind === 'course' ? scopeTopics : null,
    // S-211: a course only pointed at is lit softly: the rest dims a little, and the map stays where it is.
    quietLit: Boolean(highlight?.quiet),
    litStrong: Boolean(highlight?.strong),
    pointed: pointed?.from === 'card' ? pointed.id : null,
    keyOpen,
    panels: previous?.panels ?? [],
    focusDim: hover ? 0.22 : 0.5,
    named,
    missing,
    activeGroup: previous?.activeGroup ?? null,
    hoverRegion: previous?.hoverRegion ?? null,
    view: previous?.view ?? { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 },
    glow,
    reliefCanvas: reliefRef.current,
    dpr: window.devicePixelRatio || 1,
    ghost,
  };

  // --- size ---
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    return () => observer.disconnect();
  }, []);

  // --- forces: topics live inside their cluster's region; links only tug within a cluster ---
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || size.width === 0) return;
    fg.d3Force('center', null as Tunable);
    // S-252: while a topic is dragged, and while the map settles after it, only its surroundings take part.
    const near = () => {
      const last = (dragAnchor.current = draggingNode.current ?? dragAnchor.current);
      return last ? { x: last.x ?? 0, y: last.y ?? 0 } : null;
    };
    // S-127: topics interact most inside a cluster, less across clusters, hardly across domains.
    fg.d3Force('charge', levelCharge(34, near) as Tunable);
    (fg.d3Force('link') as Tunable)
      ?.distance(38)
      .strength((l: GLink) => (l.sameCluster ? 0.07 : 0));
    fg.d3Force('region', regionForce(near) as Tunable);
    fg.d3Force('collide', nearOnly(forceCollide<GNode>((n) => n.radius + 8.5).strength(0.9) as Tunable, near) as Tunable);
    // S-211: last of all, a deadband: what is barely pushed does not move, so nothing far from a drag trembles.
    fg.d3Force(
      'calm',
      calm(0.02, near) as Tunable,
    );
    setForcesReady(true);
  }, [size.width]);

  // --- persistence: positions are saved so the map looks the same next time ---
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleSave = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const current = modelRef.current;
      if (!current) return;
      const entries = current.nodes
        .filter((n) => Number.isFinite(n.x) && Number.isFinite(n.y))
        .map((n) => ({ topicId: n.id, x: Math.round(n.x! * 10) / 10, y: Math.round(n.y! * 10) / 10, pinned: n.pinned }));
      const regions = current.regions
        .filter((r) => r.moved)
        .map((r) => ({ id: r.id, x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10 }));
      if (exampleRef.current) return keepSampleLayout(entries, regions);
      api.saveLayout(entries, regions).catch(() => {
        // The map still works without persistence; the next save will retry.
      });
    }, 900);
  }, []);
  useEffect(() => () => clearTimeout(saveTimer.current), []);

  // --- camera ---
  const flight = useRef<(() => void) | null>(null);
  /** Eases the camera to a place and zoom; with reduced motion it is simply there. */
  const moveCamera = useCallback(
    (x: number, y: number, k: number, ms: number) => {
      const fg = fgRef.current;
      if (!fg) return;
      flight.current?.();
      const at = fg.centerAt();
      const from = { x: at.x, y: at.y, k: fg.zoom() };
      flight.current = flyCamera(from, { x, y, k }, reducedMotion || !Number.isFinite(from.x) ? 0 : ms, (cx, cy, ck) => {
        fg.centerAt(cx, cy);
        fg.zoom(ck);
      });
    },
    [reducedMotion],
  );
  /** The learner has wheeled or pressed on the map: from then on the camera is theirs, and no late first fit takes it back. */
  const tookCamera = useRef(false);
  // A wheel or a press on the map takes the camera back from a flight in progress. Heard on the way down to the
  // canvas: the library's zoom stops a wheel there, and it never came back up to this element.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const stop = () => {
      tookCamera.current = true;
      flight.current?.();
    };
    el.addEventListener('wheel', stop, { passive: true, capture: true });
    el.addEventListener('pointerdown', stop, { capture: true });
    return () => {
      el.removeEventListener('wheel', stop, { capture: true });
      el.removeEventListener('pointerdown', stop, { capture: true });
      flight.current?.();
    };
  }, []);
  const panelShift = useCallback(
    (zoom: number) => (useApp.getState().topicId && size.width > 820 ? PANEL_WIDTH / 2 / zoom : 0),
    [size.width],
  );
  const flyToNode = useCallback(
    (node: GNode, ms: number) => {
      const zoom = Math.max(FOCUS_ZOOM, frame.current?.scale ?? 1);
      // The topic panel covers the right edge; centre on what remains visible.
      const shift = size.width > 820 ? PANEL_WIDTH / 2 / zoom : 0;
      moveCamera((node.x ?? 0) + shift, node.y ?? 0, zoom, ms);
    },
    [size.width, moveCamera],
  );
  const flyToRegion = useCallback(
    (region: GRegion) => {
      const zoom = Math.max(1.05, Math.min(2.4, (Math.min(size.width, size.height) * 0.4) / region.r));
      moveCamera(region.x + panelShift(zoom), region.y, zoom, 800);
    },
    [size.width, size.height, panelShift, moveCamera],
  );
  const flyToDomain = useCallback(
    (domain: GDomain) => {
      const b = domainBounds(domain);
      const zoom = Math.max(0.3, Math.min(1.6, (Math.min(size.width, size.height) * 0.42) / b.r));
      moveCamera(b.x + panelShift(zoom), b.y, zoom, 800);
    },
    [size.width, size.height, panelShift, moveCamera],
  );
  // Clicking a domain's or a cluster's name goes in and veils everything else.
  const focusRegion = useCallback(
    (region: GRegion) => {
      setScope({ kind: 'region', id: region.id });
      flyToRegion(region);
    },
    [setScope, flyToRegion],
  );
  const focusDomain = useCallback(
    (domain: GDomain) => {
      setScope({ kind: 'domain', id: domain.id });
      flyToDomain(domain);
    },
    [setScope, flyToDomain],
  );

  // Fits every region, leaving room at the top for domain names and the lens caption. This is the view the map opens
  // on and the one "Whole map" and an unpinned course come back to; on a narrow screen it is the closer one below.
  const fit = useCallback(
    (ms = 600, only?: Set<string>, right = 40) => {
      const fg = fgRef.current;
      const current = modelRef.current;
      if (!fg || !current || current.regions.length === 0 || size.width === 0) return;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      const regions = only ? current.regions.filter((r) => only.has(r.id)) : current.regions;
      if (regions.length === 0) return;
      for (const r of regions) {
        x0 = Math.min(x0, r.x - r.r);
        y0 = Math.min(y0, r.y - r.r);
        x1 = Math.max(x1, r.x + r.r);
        y1 = Math.max(y1, r.y + r.r);
      }
      // S-304: a narrow screen held the whole map as a strip across its middle, the lands too small to read. There
      // the map is fitted to the screen's height and opens on the domain known best; the rest is a pan away. A map
      // that fits the width at that size anyway is framed whole, below.
      const home = !only && !exampleRef.current && size.width <= NARROW ? mostKnownDomain(current) : null;
      // Room for the bar, the view switch and one domain name; at the bottom the key and the zoom buttons stay clear.
      const above = 136;
      const below = 72;
      const tall = (size.height - above - below) / (y1 - y0);
      if (home && tall * (x1 - x0) > size.width - 80) {
        const west = Math.min(...home.regions.map((r) => r.x - r.r));
        const east = Math.max(...home.regions.map((r) => r.x + r.r));
        // Never so close that the domain itself is cut by the sides.
        const zoom = Math.min(tall, (size.width - 80) / (east - west));
        // On that domain, but not looking past the edge of the map.
        const half = (size.width / 2 - 40) / zoom;
        moveCamera(Math.min(Math.max((west + east) / 2, x0 + half), x1 - half), (y0 + y1) / 2 - (above - below) / 2 / zoom, zoom, ms);
        return;
      }
      // Room for the bar, the view switch and the domain names above their land.
      const top = exampleRef.current ? 96 : 118;
      // A proposal's labels hang outside its clusters; leave them room.
      const side = only ? 140 : 40;
      const bottom = exampleRef.current ? 96 : 40;
      const zoom = Math.min(only ? 2.2 : Infinity, (size.width - side - right) / (x1 - x0), (size.height - top - bottom) / (y1 - y0));
      moveCamera((x0 + x1) / 2 + (right - side) / 2 / zoom, (y0 + y1) / 2 - (top - bottom) / 2 / zoom, zoom, ms);
    },
    [size.width, size.height, moveCamera],
  );

  const didInitialFit = useRef(false);
  const [initialFitDone, setInitialFitDone] = useState(false);
  // --- a previewed change: once per proposal, the camera takes in everything it touches ---
  const ghostKey = ghost ? [...ghost.clusters, ...ghost.topics].slice(0, 40).join() + [...ghost.moved, ...ghost.updated].join() : '';
  const fittedGhost = useRef('');
  useEffect(() => {
    if (!ghost || !ghostKey || fittedGhost.current === ghostKey || size.width === 0 || !didInitialFit.current) return;
    const current = modelRef.current;
    if (!current) return;
    const regions = new Set<string>([...ghost.clusters, ...[...ghost.moved].filter((id) => current.regionById.has(id))]);
    for (const id of [...ghost.topics, ...ghost.updated, ...ghost.moved]) {
      const node = current.byId.get(id);
      if (node) regions.add(node.region.id);
    }
    fittedGhost.current = ghostKey;
    // Let the new clusters settle into place first.
    const timer = setTimeout(() => fit(700, regions, size.width > 900 ? PANEL_WIDTH + 40 : 40), 120);
    return () => clearTimeout(timer);
  }, [ghost, ghostKey, fit, size.width, initialFitDone]);

  /** S-303: a map without saved places has been framed once already, while its topics still settle. */
  const framedEarly = useRef(false);
  useEffect(() => {
    if (didInitialFit.current || size.width === 0 || !fgRef.current || !forcesReady) return;
    if (!startedWithLayout && !settled) {
      // S-303: until its topics had settled (up to 3.5 s) such a map stood at the library's own zoom, cut by the
      // screen's edges, and then jumped into its frame. The clusters' places are known before any topic moves, so
      // the camera frames them at once; everything else still waits for the topics, as it did.
      if (!framedEarly.current) {
        framedEarly.current = true;
        requestAnimationFrame(() => fit(0, undefined, ghost && size.width > 900 ? PANEL_WIDTH + 40 : 40));
      }
      return;
    }
    didInitialFit.current = true;
    // S-211: clusters of one domain that crowd each other get their room, once, before the map shows.
    {
      const all = new Set(model.regions.map((r) => r.id));
      let moved = 0;
      for (let i = 0; i < 160; i++) {
        const moves = groupStep(model.regions, { held: new Set(), active: all, within: true });
        if (moves.length === 0) break;
        for (const m of moves) {
          moveRegions([m.region], m.dx, m.dy);
          moved += Math.abs(m.dx) + Math.abs(m.dy);
        }
      }
      if (moved > 1 && !exampleRef.current) scheduleSave();
      // S-223: where each topic now sits is its place: pushed aside later, it comes back here.
      for (const n of model.nodes) n.rest ??= restOf(n);
    }
    const node = selectedId ? model.byId.get(selectedId) : undefined;
    if (node) {
      flyToNode(node, 0);
    } else if (!(framedEarly.current && tookCamera.current)) {
      // A frame later, so the library has measured the canvas. Not when the map was framed early (S-303) and the
      // learner has zoomed or panned since: on a slow computer the topics settle seconds later, and the view they
      // chose must not jump back to the whole map.
      requestAnimationFrame(() => fit(0, undefined, ghost && size.width > 900 ? PANEL_WIDTH + 40 : 40));
    }
    setInitialFitDone(true);
  }, [size.width, forcesReady, settled, startedWithLayout, selectedId, model, fit, flyToNode]);

  // S-181: pointing at a course's topic on the map lights its row in the course card.
  useEffect(() => {
    const app = useApp.getState();
    if (hover && scopeTopics?.has(hover.id)) app.setPointed({ id: hover.id, from: 'map' });
    else if (app.pointed?.from === 'map') app.setPointed(null);
  }, [hover, scopeTopics]);

  /**
   * Frames a set of topics in the part of the map no panel covers (S-181 review): the course card on
   * the left, a card or draft on the right, a toast at the bottom. Names hang to the right of their
   * points, so that side gets more room.
   */
  const fitTopics = useCallback(
    (ids: Set<string>, ms = 900) => {
      const current = modelRef.current;
      const el = containerRef.current;
      if (!current || !el || size.width === 0) return;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const id of ids) {
        const n = current.byId.get(id);
        if (!n) continue;
        x0 = Math.min(x0, n.x ?? 0);
        y0 = Math.min(y0, n.y ?? 0);
        x1 = Math.max(x1, n.x ?? 0);
        y1 = Math.max(y1, n.y ?? 0);
      }
      if (!Number.isFinite(x0)) return;
      const box = el.getBoundingClientRect();
      let left = 40;
      let right = 40;
      let bottom = 40;
      const top = 118;
      for (const panel of document.querySelectorAll<HTMLElement>('.graph-screen aside:not(.mapkey), .courses-body, .toast')) {
        const r = panel.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right - box.left < box.width * 0.45) left = Math.max(left, r.right - box.left + 24);
        else if (r.left - box.left > box.width * 0.55) right = Math.max(right, box.right - r.left + 24);
        else if (r.top - box.top > box.height * 0.6) bottom = Math.max(bottom, box.bottom - r.top + 16);
      }
      // Room for the names: most hang to the right of their points.
      const padL = 30;
      const padR = 190;
      const padY = 30;
      const w = Math.max(1, size.width - left - right - padL - padR);
      const h = Math.max(1, size.height - top - bottom - 2 * padY);
      const zoom = Math.min(2.2, w / Math.max(x1 - x0, 1), h / Math.max(y1 - y0, 1));
      // The middle of the free area, as an offset from the middle of the screen.
      const mx = (left + padL + (size.width - right - padR)) / 2 - size.width / 2;
      const my = (top + (size.height - bottom)) / 2 - size.height / 2;
      moveCamera((x0 + x1) / 2 - mx / zoom, (y0 + y1) / 2 - my / zoom, zoom, ms);
    },
    [size.width, size.height, moveCamera],
  );

  // S-190: a domain or cluster chosen in search is flown to once, the way a click on its name does.
  const flownScope = useRef<MapScope | null>(null);
  useEffect(() => {
    if (!scope?.fly || !initialFitDone || flownScope.current === scope) return;
    flownScope.current = scope;
    const timer = setTimeout(() => {
      if (scope.kind === 'region') {
        const region = model.regionById.get(scope.id);
        if (region) flyToRegion(region);
      } else if (scope.kind === 'domain') {
        const domain = model.domains.find((d) => d.id === scope.id);
        if (domain) flyToDomain(domain);
      }
    }, 160);
    return () => clearTimeout(timer);
  }, [scope, initialFitDone, model, flyToRegion, flyToDomain]);

  // The Course view frames the course's clusters once it is chosen (and once the map has its first fit).
  const fittedCourse = useRef<string | null>(null);
  useEffect(() => {
    if (scope?.kind !== 'course') {
      fittedCourse.current = null;
      return;
    }
    if (!scopeSet || !initialFitDone || fittedCourse.current === scope.id) return;
    fittedCourse.current = scope.id;
    // After the first fit has run, and after the course card has opened, so the panels are measured.
    const timer = setTimeout(() => (scopeTopics && scopeTopics.size > 0 ? fitTopics(scopeTopics) : fit(900, scopeSet, 40)), 320);
    return () => clearTimeout(timer);
  }, [scope, scopeSet, scopeTopics, initialFitDone, fit, fitTopics]);

  // A course or an exam pointed at in My courses: the map eases to its topics, after a moment so that
  // running the pointer down the list does not swing the map about.
  useEffect(() => {
    if (!highlight || highlight.quiet || highlight.strong || !scopeSet || !initialFitDone) return;
    const timer = setTimeout(() => (scopeTopics && scopeTopics.size > 0 ? fitTopics(scopeTopics) : fit(900, scopeSet, 40)), 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight?.key, initialFitDone]);

  useEffect(() => {
    if (flyTo === 0 || !selectedId) return;
    const node = model.byId.get(selectedId);
    if (node) flyToNode(node, GLIDE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyTo]);

  useEffect(() => {
    if (refit > 0) fit(900);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refit]);

  useImperativeHandle(
    handle,
    () => ({
      zoomBy(factor) {
        const fg = fgRef.current;
        if (!fg) return;
        const at = fg.centerAt();
        moveCamera(at.x, at.y, Math.max(0.12, Math.min(9, (frame.current?.scale ?? 1) * factor)), 260);
      },
      fit: () => {
        setScope(null);
        fit();
      },
    }),
    [fit, setScope, moveCamera],
  );

  // --- pinning: double-click toggles it, in both directions ---
  const togglePin = useCallback(
    (node: GNode) => {
      node.pinned = !node.pinned;
      node.fx = node.pinned ? node.x : undefined;
      node.fy = node.pinned ? node.y : undefined;
      // An unpinned topic settles where it is; the rest of the map stays still.
      dragAnchor.current = node;
      showToast(node.pinned ? `Pinned ${node.title}` : `Unpinned ${node.title}`);
      scheduleSave();
      if (!node.pinned) fgRef.current?.d3ReheatSimulation();
    },
    [showToast, scheduleSave],
  );

  const lastClick = useRef<{ id: string; at: number } | null>(null);
  const onNodeClick = useCallback(
    (node: GNode) => {
      const now = performance.now();
      const before = lastClick.current;
      if (before && before.id === node.id && now - before.at < DOUBLE_CLICK_MS) {
        lastClick.current = null;
        togglePin(node);
        return;
      }
      lastClick.current = { id: node.id, at: now };
      // S-135: a click glides the map to the topic.
      select(node.id, { fly: true });
    },
    [select, togglePin],
  );

  const onNodeDrag = useCallback((node: GNode, translate: { x: number; y: number }) => {
    // Shift-drag moves the topic's whole cluster with it.
    if (draggingNode.current !== node) {
      draggingNode.current = node;
      // S-223: the topic in the hand does not drag its neighbours along by their lines.
      (fgRef.current?.d3Force('link') as Tunable | undefined)?.strength((l: GLink) => (l.sameCluster && l.source !== node && l.target !== node ? 0.07 : 0));
    }
    const shift = shiftHeld.current;
    if (!shift) return;
    const region = node.region;
    if (!dragTotal.current) {
      shiftStart.current = { region, x: region.x, y: region.y };
      holdGroups([region]);
    }
    const dx = translate.x - (dragTotal.current?.x ?? 0);
    const dy = translate.y - (dragTotal.current?.y ?? 0);
    dragTotal.current = { x: translate.x, y: translate.y };
    moveRegions([region], dx, dy, node);
  }, []);

  const onNodeDragEnd = useCallback(
    (node: GNode) => {
      draggingNode.current = null;
      dragTotal.current = null;
      (fgRef.current?.d3Force('link') as Tunable | undefined)?.strength((l: GLink) => (l.sameCluster ? 0.07 : 0));
      const start = shiftStart.current;
      shiftStart.current = null;
      if (start) releaseGroups(returnIfStrayed([start.region], start.x, start.y));
      // The library holds a dragged node in place; whether it stays there is decided by its pin alone.
      node.fx = node.pinned ? node.x : undefined;
      node.fy = node.pinned ? node.y : undefined;
      // S-188: let go of, it eases back into its cluster instead of snapping. S-223: where it was put is its
      // place now (kept inside its cluster), so even a short move counts.
      if (!node.pinned) node.releasedAt = performance.now();
      if (!start) node.rest = restOf(node);
      scheduleSave();
    },
    [scheduleSave],
  );

  // --- moving a whole cluster or domain ---
  const shiftHeld = useRef(false);
  const dragTotal = useRef<{ x: number; y: number } | null>(null);
  const groupDrag = useRef<{ regions: GRegion[]; domain?: GDomain; lastX: number; lastY: number; moved: boolean; travel: number; startX: number; startY: number } | null>(null);
  /**
   * S-211: a dragged group has weight. The pointer only says where it should go (`x`, `y` still to travel);
   * each frame it covers a share of that (`rate`, smaller for a bigger group), so a domain trails the hand and
   * glides to a stop while a small cluster keeps up. `done` runs once it has arrived after being let go.
   */
  const glide = useRef<{ regions: GRegion[]; x: number; y: number; rate: number; done: (() => void) | null } | null>(null);
  /** Where the cluster moved by a Shift-drag started, so it can go back if it strays. */
  const shiftStart = useRef<{ region: GRegion; x: number; y: number } | null>(null);
  /**
   * A group of clusters on its way back to where it was picked up: one eased move of `SPRING_MS`
   * from where it was let go, so it always ends, on its spot, however slow the frames are.
   */
  const springBack = useRef<{ regions: GRegion[]; x: number; y: number; fromX: number; fromY: number; start: number } | null>(null);

  /** Sends a group that left its domain back where it came from, with a word on why. */
  const returnIfStrayed = (regions: GRegion[], startX: number, startY: number) => {
    const current = modelRef.current;
    const lead = regions[0];
    if (!current || !lead || !strayed(current, regions)) return false;
    springBack.current = { regions, x: startX, y: startY, fromX: lead.x, fromY: lead.y, start: performance.now() };
    const domain = current.domains.find((d) => d.id === lead.domainId)?.name ?? 'its domain';
    showToast(regions.length === 1 ? `${lead.name} belongs to ${domain}, so it went back` : `${domain} went back: it was on top of another domain`);
    return true;
  };
  const suppressClick = useRef(false);

  function moveRegions(regions: GRegion[], dx: number, dy: number, except?: GNode) {
    const current = modelRef.current;
    if (!current || (dx === 0 && dy === 0)) return;
    const ids = new Set(regions.map((r) => r.id));
    for (const region of regions) {
      region.x += dx;
      region.y += dy;
      region.moved = true;
    }
    for (const n of current.nodes) {
      if (!ids.has(n.clusterId) || n === except) continue;
      n.x = (n.x ?? 0) + dx;
      n.y = (n.y ?? 0) + dy;
      if (n.fx !== undefined) n.fx += dx;
      if (n.fy !== undefined) n.fy += dy;
    }
    // S-211: the simulation is left asleep: a group is carried whole, and waking every topic on the map
    // for it made the rest of the land tremble.
  }

  /**
   * S-188: the physics between groups. While clusters are held, what they run into is nudged aside and
   * drifts back once passed. S-258: once let go, `planDrop` solves where everything ends (no overlaps, and
   * nothing that was not in the way moves) and it all slides there in one eased move (`slide`).
   */
  const panelAge = useRef(99);
  const groups = useRef<{
    held: Set<string>;
    active: Set<string>;
    /** S-223: where each cluster pushed in this move was before, so it can come back. */
    origin: Map<string, { x: number; y: number }>;
    /** Where the group was picked up (its first cluster), so a drop knows which way it travelled. */
    from: { region: GRegion; x: number; y: number };
    /** S-258: let go of and finishing its glide: nothing is nudged or pushed any more, the drop decides. */
    letGo?: boolean;
  } | null>(null);
  /** S-258: a drop sliding to its solved places. */
  const slide = useRef<{ plan: DropPlan; start: number } | null>(null);
  function holdGroups(regions: GRegion[]) {
    // A drop still sliding is there at once: the new grab starts clean.
    finishSlide();
    for (const n of modelRef.current?.nodes ?? []) n.rest ??= restOf(n);
    const ids = new Set(regions.map((r) => r.id));
    const lead = regions[0]!;
    groups.current = { held: ids, active: new Set(ids), origin: new Map(), from: { region: lead, x: lead.x, y: lead.y } };
  }
  /** Lets the held groups go; `back` when they are springing back to where they were picked up. */
  function releaseGroups(back: boolean) {
    const g = groups.current;
    const current = modelRef.current;
    groups.current = null;
    if (!g || !current) return;
    // Put down, it stays where it was put as far as it can and what it landed on makes room; sent back, it returns
    // by `springBack` and only what it nudged on the way goes home.
    const sent = springBack.current;
    const at = new Map<string, { x: number; y: number }>();
    if (back && sent?.regions[0]) {
      const dx = sent.x - sent.regions[0].x;
      const dy = sent.y - sent.regions[0].y;
      for (const r of sent.regions) at.set(r.id, { x: r.x + dx, y: r.y + dy });
    }
    const came = { x: g.from.region.x - g.from.x, y: g.from.region.y - g.from.y };
    const plan = planDrop(current.regions, current.domains, current.nodes, back ? { dropped: new Set(), fixed: g.held, at, origin: g.origin } : { dropped: g.held, origin: g.origin, came });
    slide.current = { plan, start: performance.now() };
    if (reducedMotion) finishSlide();
  }
  /** Moves a drop's slide on to this frame; done, everything stays where it ended and the layout is saved. */
  function stepSlide(end = false) {
    const s = slide.current;
    if (!s) return;
    const t = end || s.plan.ms <= 0 ? 1 : (performance.now() - s.start) / s.plan.ms;
    slideTo(s.plan, t);
    if (t < 1) return;
    slide.current = null;
    // Where a dot came to rest is its place now: a dot that stepped aside does not drift back afterwards.
    for (const m of s.plan.nodes) m.node.rest = restOf(m.node);
    scheduleSave();
  }
  function finishSlide() {
    stepSlide(true);
  }
  function stepGroups() {
    stepSlide();
    const g = groups.current;
    const current = modelRef.current;
    if (!g || !current || g.letGo) return;
    // S-223: while something is held, what it touches is nudged aside softly and comes back once it has passed.
    for (const m of groupStep(current.regions, { held: g.held, active: g.active, origin: g.origin })) {
      moveRegions([m.region], m.dx, m.dy);
      g.active.add(m.region.id);
    }
    settleTopics(current, g.active, g.held);
  }

  /**
   * S-223: the topics of the clusters in play (and of those they touch) are bodies: dots never sit on each
   * other, and those pushed off their place drift back to it. Returns how far they moved.
   */
  function settleTopics(current: GraphModel, active: Set<string>, held: Set<string>) {
    const near = new Set<string>();
    const playing = current.regions.filter((r) => active.has(r.id) || held.has(r.id));
    for (const q of current.regions) {
      if (playing.some((a) => a === q || Math.hypot(a.x - q.x, a.y - q.y) < a.r + q.r + 12)) near.add(q.id);
    }
    const nodes = current.nodes.filter((n) => near.has(n.clusterId));
    // S-252: topics of clusters that were not moved stay exactly where they are; a moved cluster's topics step around them.
    const still = (n: GNode) => n.pinned || n === draggingNode.current || !(active.has(n.clusterId) || held.has(n.clusterId));
    const restored = restoreTopics(nodes, 0.12, still);
    const before = nodes.map((n) => [n.x ?? 0, n.y ?? 0] as const);
    const parted = separateTopics(nodes, 0.5, still);
    // S-252: a dot pushed off its place by another takes the new spot as its place, so the two do not take turns
    // pulling back and pushing apart (a tremble that never ends).
    if (parted > 0) {
      nodes.forEach((n, i) => {
        if (Math.abs((n.x ?? 0) - before[i]![0]) + Math.abs((n.y ?? 0) - before[i]![1]) > 0.001) n.rest = restOf(n);
      });
    }
    return restored + parted;
  }

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const local = (event: PointerEvent | MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const groupUnder = (event: PointerEvent | MouseEvent): { regions: GRegion[]; domain?: GDomain } | null => {
      const current = modelRef.current;
      const f = frame.current;
      if (!current || !f) return null;
      const p = local(event);
      const hit = lettering.current.hit(p.x, p.y);
      if (hit?.kind === 'domain') {
        const domain = current.domains.find((d) => d.id === hit.id);
        return domain ? { regions: domain.regions, domain } : null;
      }
      if (hit?.kind === 'region') return { regions: [current.regionById.get(hit.id)!] };
      return null;
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const group = groupUnder(event);
      if (!group) return;
      // Claim the gesture before the map starts panning.
      event.stopPropagation();
      event.preventDefault();
      // A group still springing back is on its spot at once.
      const sent = springBack.current;
      if (sent?.regions[0]) moveRegions(sent.regions, sent.x - sent.regions[0].x, sent.y - sent.regions[0].y);
      springBack.current = null;
      // A group still gliding from the last drag settles at once: the new grab starts clean.
      if (glide.current?.done) {
        const g0 = glide.current;
        moveRegions(g0.regions, g0.x, g0.y);
        glide.current = null;
        g0.done?.();
      }
      const lead = group.regions[0]!;
      groupDrag.current = { ...group, lastX: event.clientX, lastY: event.clientY, moved: false, travel: 0, startX: lead.x, startY: lead.y };
      holdGroups(group.regions);
      glide.current = reducedMotion ? null : { regions: group.regions, x: 0, y: 0, rate: followRate(group.regions.reduce((sum, r) => sum + r.count, 0)), done: null };
      setGroupHint(null);
      el.setPointerCapture(event.pointerId);
      el.style.cursor = 'grabbing';
    };
    const onMove = (event: PointerEvent) => {
      shiftHeld.current = event.shiftKey;
      const drag = groupDrag.current;
      const f = frame.current;
      if (!f) return;
      if (drag) {
        const dx = (event.clientX - drag.lastX) / f.scale;
        const dy = (event.clientY - drag.lastY) / f.scale;
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        // A click that wobbles a pixel or two is still a click.
        if (Math.abs(dx) + Math.abs(dy) > 0) drag.travel += Math.abs(dx) + Math.abs(dy);
        if (drag.travel * f.scale > 3) drag.moved = true;
        const gl = glide.current;
        if (gl && gl.regions === drag.regions) {
          gl.x += dx;
          gl.y += dy;
        } else moveRegions(drag.regions, dx, dy);
        return;
      }
      // Names of clusters and domains are handles: show that they can be grabbed, and say what would move.
      const p = local(event);
      const hit = lettering.current.hit(p.x, p.y);
      f.activeGroup = hit?.id ?? null;
      const current = modelRef.current;
      const fg = fgRef.current;
      if (current && fg) {
        const at = fg.screen2GraphCoords(p.x, p.y);
        f.hoverRegion = regionAt(current, at.x, at.y)?.id ?? null;
      }
      const overTopic = frame.current?.hoverId != null;
      el.style.cursor = hit ? 'grab' : overTopic ? 'grab' : '';
      const hint = hit
        ? hit.kind === 'domain'
          ? `Click to focus on ${current?.domains.find((d) => d.id === hit.id)?.name ?? 'this domain'}. Drag to move it`
          : `Click to focus on ${current?.regionById.get(hit.id)?.name ?? 'this cluster'}. Drag to move it`
        : null;
      setGroupHint((before) => (before === hint ? before : hint));
      if (hintRef.current) hintRef.current.style.transform = `translate(${p.x + 14}px, ${p.y + 18}px)`;
    };
    const onUp = (event: PointerEvent) => {
      const drag = groupDrag.current;
      if (!drag) return;
      groupDrag.current = null;
      el.releasePointerCapture(event.pointerId);
      el.style.cursor = '';
      if (drag.moved) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 60);
        if (groups.current) groups.current.letGo = true;
        const settle = () => {
          // S-188: a whole domain is not sent back; the physics clears any overlap. A cluster that left its domain is.
          const back = !drag.domain && returnIfStrayed(drag.regions, drag.startX, drag.startY);
          releaseGroups(back);
          if (!back) scheduleSave();
        };
        // It finishes its glide to where it was let go, then settles.
        const gl = glide.current;
        if (gl && gl.regions === drag.regions) gl.done = settle;
        else settle();
      } else if (drag.domain) {
        glide.current = null;
        // A plain click on a name goes in and focuses there. The name moves away, so it is no longer pointed at.
        groups.current = null;
        if (frame.current) frame.current.activeGroup = null;
        setGroupHint(null);
        focusDomain(drag.domain);
      } else if (drag.regions.length === 1) {
        glide.current = null;
        groups.current = null;
        if (frame.current) frame.current.activeGroup = null;
        setGroupHint(null);
        focusRegion(drag.regions[0]!);
      }
    };
    const stopMouse = (event: MouseEvent) => {
      if (groupUnder(event)) event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      shiftHeld.current = event.shiftKey;
    };

    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('mousedown', stopMouse, true);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('mousedown', stopMouse, true);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [scheduleSave, focusRegion, focusDomain]);

  const onBackgroundClick = useCallback(
    (event: MouseEvent) => {
      if (suppressClick.current) return;
      const fg = fgRef.current;
      const f = frame.current;
      if (!fg || !f) return;
      // On the atlas, clicking a cluster goes into it.
      const p = fg.screen2GraphCoords(event.offsetX, event.offsetY);
      const region = regionAt(model, p.x, p.y);
      if (region && f.detail < 0.6) {
        focusRegion(region);
        return;
      }
      // ADR 0029: a click on empty map (no name under it) gets the scene's small answer.
      const named = lettering.current.placed.some(({ box }) => event.offsetX >= box[0] - 4 && event.offsetX <= box[2] + 4 && event.offsetY >= box[1] - 4 && event.offsetY <= box[3] + 4);
      if (!named) scene.current?.tap(p.x, p.y);
      // Clicking outside the focused domain or cluster lets the whole map back in.
      if (f.scope && !(region && f.scope.has(region.id))) setScope(null);
      select(null);
    },
    [model, select, focusRegion, setScope, scene],
  );

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    const tip = tooltipRef.current;
    const box = containerRef.current?.getBoundingClientRect();
    if (!tip || !box) return;
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const at = scene.current && fgRef.current?.screen2GraphCoords(x, y);
    if (at) scene.current!.setPointer(at.x, at.y);
    const flip = x > box.width - 320;
    tip.style.transform = `translate(${flip ? x - 16 : x + 16}px, ${y + 18}px) translateX(${flip ? '-100%' : '0'})`;
  }, [scene]);

  // A small handle for tests and debugging: where a topic is on screen.
  useEffect(() => {
    const api = {
      screenOf(id: string) {
        const node = modelRef.current?.byId.get(id);
        const fg = fgRef.current;
        if (!node || !fg) return null;
        return fg.graph2ScreenCoords(node.x ?? 0, node.y ?? 0);
      },
      /** Every name on the map now, with its screen box. */
      labels: () => lettering.current.placed,
      /** S-211, for the physics checks: where every topic and cluster is right now. */
      nodes: () => (modelRef.current?.nodes ?? []).map((n) => ({ id: n.id, x: n.x ?? 0, y: n.y ?? 0, clusterId: n.clusterId, domainId: n.domainId })),
      regions: () => (modelRef.current?.regions ?? []).map((r) => ({ id: r.id, x: r.x, y: r.y, r: r.r, domainId: r.domainId })),
      /** S-225: the topics Foundations lights, by layer (0 = a basic), with how strongly each shows now. */
      foundations: () => {
        const f = frame.current;
        return (modelRef.current?.nodes ?? [])
          .filter((n) => n.basisDepth !== null)
          .map((n) => ({ id: n.id, depth: n.basisDepth!, supports: n.basisFor, emphasis: f ? emphasis(n, f) : null }));
      },
      labelOf(kind: 'domain' | 'region', id: string) {
        const current = modelRef.current;
        const f = frame.current;
        if (!current || !f) return null;
        for (let y = 0; y < f.height; y += 6) {
          for (let x = 0; x < f.width; x += 6) {
            const hit = lettering.current.hit(x, y);
            if (hit?.kind === kind && hit.id === id) return { x: x + 4, y: y + 4 };
          }
        }
        return null;
      },
      regionOf: (id: string) => {
        const r = modelRef.current?.regionById.get(id);
        return r ? { x: r.x, y: r.y } : null;
      },
      scale: () => frame.current?.scale ?? 0,
      /** True once the map has had its first fit (a map without saved places waits for its topics to settle, S-303). */
      fitted: () => didInitialFit.current,
      /** Lines drawn for the topic in focus, each way. */
      routes: () => (frame.current?.routes ? { before: frame.current.routes.before.length, after: frame.current.routes.after.length } : null),
      /** Clusters the map is focused on, if any. */
      scoped: () => (frame.current?.scope ? [...frame.current.scope] : null),
      /** S-226: the topics lit (a course, an exam pointed at or pinned), and whether softly (pointed at only). */
      lit: () => (frame.current?.lit ? [...frame.current.lit].sort() : null),
      quietLit: () => Boolean(frame.current?.quietLit),
      /** S-243: an exam pointed at is marked strongly. */
      litStrong: () => Boolean(frame.current?.litStrong),
      /** Focuses a cluster, as a click on its name does. */
      focus: (id: string) => useApp.getState().setScope({ kind: 'region', id }),
    };
    (window as unknown as { __brainMap?: typeof api }).__brainMap = api;
    return () => {
      delete (window as unknown as { __brainMap?: typeof api }).__brainMap;
    };
  }, []);

  // --- drawing ---
  const onRenderFramePre = useCallback(
    (ctx: CanvasRenderingContext2D, scale: number) => {
      const f = frame.current;
      const fg = fgRef.current;
      if (!f || !fg) return;
      f.scale = scale;
      f.detail = detailAt(scale);
      f.reliefCanvas = reliefRef.current;
      f.dpr = window.devicePixelRatio || 1;
      f.time = performance.now() / 1000;
      const a = fg.screen2GraphCoords(0, 0);
      const b = fg.screen2GraphCoords(size.width, size.height);
      const pad = 60 / scale;
      f.origin = { x: a.x, y: a.y };
      f.view = { x0: a.x - pad, y0: a.y - pad, x1: b.x + pad, y1: b.y + pad };
      // A topic stays put only while it is pinned or being dragged, whatever the library last did to it.
      for (const n of model.nodes) {
        if (n === draggingNode.current) continue;
        if (n.pinned) {
          n.fx ??= n.x;
          n.fy ??= n.y;
        } else if (n.fx !== undefined || n.fy !== undefined) {
          n.fx = undefined;
          n.fy = undefined;
        }
      }
      // S-211: a held (or just released) group covers a share of the way to the pointer each frame.
      const gl = glide.current;
      if (gl) {
        const left = Math.hypot(gl.x, gl.y);
        const share = left * scale < 0.4 ? 1 : gl.rate;
        const dx = gl.x * share;
        const dy = gl.y * share;
        gl.x -= dx;
        gl.y -= dy;
        moveRegions(gl.regions, dx, dy);
        if (gl.done && share === 1) {
          const done = gl.done;
          glide.current = null;
          done();
        }
      }
      // A cluster that left its domain eases back, the way a dragged topic springs back into its cluster.
      const back = springBack.current;
      if (back && back.regions[0]) {
        const lead = back.regions[0];
        // S-188: smooth and unhurried, and over in a fixed time.
        const t = reducedMotion ? 1 : Math.min(1, (performance.now() - back.start) / (SPRING_MS + weightMs(back.regions)));
        const e = 1 - (1 - t) ** 3;
        const x = back.fromX + (back.x - back.fromX) * e;
        const y = back.fromY + (back.y - back.fromY) * e;
        moveRegions(back.regions, x - lead.x, y - lead.y);
        if (t >= 1) {
          springBack.current = null;
          scheduleSave();
        }
      }
      stepGroups();
      // The panels over the map, a few times a second: names keep clear of them.
      if (++panelAge.current > 20) {
        panelAge.current = 0;
        f.panels = panelBoxes(containerRef.current);
      }
      // Every name stands by its subject as it is on this frame, after everything that moves things has run.
      ctx.save();
      lettering.current.update(ctx, model, f);
      ctx.restore();
      // ADR 0029: the scene moves on this frame's clock and camera, before its ground is drawn, and reads the
      // names where they are now.
      const live = scene.current;
      if (live && !live.failed) live.step({ origin: f.origin, scale, width: size.width, height: size.height, dpr: f.dpr, palette: f.palette, model, labels: () => lettering.current.placed });
      f.scene = live && !live.failed ? live : null;
      paintRegions(ctx, model, f);
      paintCourseThread(ctx, model, f);
      paintFoundationLines(ctx, model, f);
      paintSecondaryLinks(ctx, model, f);
      paintRoutes(ctx, model, f);
      paintGhosts(ctx, model, f);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, size.width, size.height, reducedMotion, scheduleSave],
  );

  const onRenderFramePost = useCallback(
    (ctx: CanvasRenderingContext2D) => {
      const f = frame.current;
      if (!f) return;
      lettering.current.draw(ctx, model, f);
      // A leader ties the selected topic to its card, like a callout on a drawing.
      const node = f.selectedId && !useApp.getState().entry ? model.byId.get(f.selectedId) : undefined;
      if (node) {
        const x = ((node.x ?? 0) - f.origin.x) * f.scale;
        const y = ((node.y ?? 0) - f.origin.y) * f.scale;
        const cx = size.width - 24 - 404;
        const cy = 78 + 44;
        if (x < cx - 30) {
          ctx.save();
          ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
          // A quiet tie between the point and its card, not a line to follow.
          ctx.strokeStyle = f.palette.ink;
          ctx.globalAlpha = 0.32;
          ctx.lineWidth = 1;
          const r = 9;
          const dy = cy - y;
          const run = Math.min(Math.abs(dy), cx - x - 30);
          ctx.beginPath();
          ctx.moveTo(x + r * 0.7, y + Math.sign(dy) * r * 0.7);
          ctx.lineTo(x + run, cy);
          ctx.lineTo(cx, cy);
          ctx.stroke();
          ctx.restore();
        }
      }
    },
    [model, size.width],
  );

  const nodeCanvasObject = useCallback((node: GNode, ctx: CanvasRenderingContext2D) => {
    if (frame.current) paintNode(node, ctx, frame.current);
  }, []);

  // Links take part in the physics only; the lines of the topic in focus are drawn by `paintRoutes`.
  const linkVisibility = useCallback(() => false, []);

  const hoverMastery = hover ? graph.mastery[hover.id] : undefined;
  const hoverTopic = hover ? graph.topics.find((t) => t.id === hover.id) : undefined;
  const hoverNext = hoverMastery && hoverMastery.level < 3 ? hoverMastery.level + 1 : null;

  return (
    // `data-veiled`: a focus has laid its veil over the ground (`paintVeil`), so the bar over the map drops its grain too (map.css).
    <div ref={containerRef} className="map" data-veiled={scopeSet && !highlight?.quiet ? '' : undefined} onPointerMove={onPointerMove}>
      <canvas ref={reliefRef} className="map-relief" aria-hidden="true" />
      <canvas ref={backRef} className="map-scene" hidden aria-hidden="true" />
      <canvas ref={underRef} className="map-scene" hidden aria-hidden="true" />
      {size.width > 0 && (
        <ForceGraph2D<GNode, GLink>
          ref={fgRef}
          graphData={forcesReady ? data : NO_DATA}
          width={size.width}
          height={size.height}
          backgroundColor="rgba(0,0,0,0)"
          nodeLabel={() => ''}
          nodeCanvasObject={nodeCanvasObject}
          nodeCanvasObjectMode={() => 'replace'}
          nodePointerAreaPaint={paintHitArea}
          linkVisibility={linkVisibility}
          linkHoverPrecision={0}
          onRenderFramePre={onRenderFramePre}
          onRenderFramePost={onRenderFramePost}
          onNodeHover={(node) => setHover(node ?? null)}
          onNodeClick={onNodeClick}
          onNodeDrag={onNodeDrag}
          onNodeDragEnd={onNodeDragEnd}
          onBackgroundClick={onBackgroundClick}
          onEngineStop={() => {
            setSettled(true);
            // S-252: settled; the next run of the simulation decides again what may move.
            dragAnchor.current = null;
            for (const n of modelRef.current?.nodes ?? []) n.rest ??= restOf(n);
            scheduleSave();
          }}
          warmupTicks={startedWithLayout ? 0 : 180}
          cooldownTicks={startedWithLayout && !settled ? 0 : 120}
          cooldownTime={3500}
          d3AlphaDecay={0.04}
          d3VelocityDecay={0.45}
          minZoom={0.12}
          maxZoom={9}
          autoPauseRedraw={false}
        />
      )}
      <canvas ref={topRef} className="map-scene" hidden aria-hidden="true" />

      <div ref={hintRef} className="map-hint" data-visible={groupHint !== null && hover === null}>
        {groupHint}
      </div>

      <div ref={tooltipRef} className="map-tip" data-visible={hover !== null}>
        {hover && hoverMastery && (
          <>
            <div className="map-tip-title">{hover.title}</div>
            <div className="map-tip-place">
              {graph.domains.find((d) => d.id === hover.domainId)?.name}
              <span aria-hidden="true"> › </span>
              <span className="serif-italic">{hover.region.name}</span>
            </div>
            <p className="map-tip-level">
              <LevelMark level={hoverMastery.level} size={16} label={false} />
              {levelLabel(hoverMastery.level)}
              {hoverNext !== null && hoverTopic && (
                <span className="faint">
                  {missing && missing.size > 0 ? 'blocked' : `${levelLabel(hoverNext)} in ${formatHours(hoverTopic.hours[hoverNext - 1] ?? 0)}`}
                </span>
              )}
            </p>
            {missing && missing.size > 0 && (
              <div className="map-tip-missing">
                Needs {[...missing].map((id) => model.byId.get(id)?.title ?? id).slice(0, 3).join(', ')}
                {missing.size > 3 ? ` and ${missing.size - 3} more` : ''}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
