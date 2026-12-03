import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { GraphHandle } from '../graph/GraphCanvas';
import { sampleGraph, type GraphView } from '../lib/api';

const GraphCanvas = lazy(() => import('../graph/GraphCanvas').then((m) => ({ default: m.GraphCanvas })));

/**
 * The example map (S-207): the sample learner's map, drawn by the real map
 * code, to look at only. "Build your map" shows it while its word "map" is
 * pointed at: that is the answer to "why build one". With `explore` it takes
 * the screen and can be dragged and zoomed ("See an example map").
 */
export function ExampleMap({ shown, explore = false }: { shown: boolean; explore?: boolean }) {
  const [graph, setGraph] = useState<GraphView | null>(null);
  // Drawn from the first time it is asked for, and kept, so it is settled when shown again.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (shown) setWanted(true);
  }, [shown]);
  useEffect(() => {
    if (!wanted || graph) return;
    let alive = true;
    void sampleGraph()
      .then((g) => alive && setGraph(g))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [wanted, graph]);
  // The whole of it in view each time it shows, and once more when it has settled.
  const handle = useRef<GraphHandle>(null);
  useEffect(() => {
    if (!shown || !graph) return;
    const timers = [60, 1200, 2600].map((ms) => window.setTimeout(() => handle.current?.fit(), ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [shown, graph, explore]);
  return (
    <div className="example-map" data-shown={shown || undefined} data-explore={explore || undefined} aria-hidden={!explore}>
      {graph && (
        <Suspense fallback={null}>
          <GraphCanvas graph={graph} handle={handle} example />
        </Suspense>
      )}
    </div>
  );
}
