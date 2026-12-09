import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/store';

/** Adds a topic to the map: a name, where it belongs, and what it builds on. */
export function NewTopicDialog() {
  const start = useApp((s) => s.newTopic);
  const graph = useApp((s) => s.graph);
  const close = useApp((s) => s.openNewTopic);
  const edit = useApp((s) => s.edit);
  const select = useApp((s) => s.select);
  const [title, setTitle] = useState('');
  const [clusterId, setClusterId] = useState('');
  const [prereqs, setPrereqs] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!start) return;
    setTitle('');
    setQuery('');
    setClusterId(start.clusterId ?? '');
    setPrereqs(start.prereq ? [start.prereq] : []);
    requestAnimationFrame(() => nameRef.current?.focus());
  }, [start]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!graph || q.length < 2) return [];
    return graph.topics.filter((t) => !prereqs.includes(t.id) && t.title.toLowerCase().includes(q)).slice(0, 5);
  }, [graph, query, prereqs]);

  if (!start || !graph) return null;
  const titleOf = (id: string) => graph.topics.find((t) => t.id === id)?.title ?? id;
  const ready = title.trim().length >= 2 && clusterId !== '';

  const submit = async () => {
    if (!ready) return;
    const reply = await edit(() => api.addTopic(title, clusterId, prereqs));
    if (reply) {
      close(null);
      select(reply.topicIds[0] ?? null, { fly: true });
    }
  };

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && close(null)}>
      <form
        className="dialog"
        role="dialog"
        aria-label="New topic"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close(null))}
      >
        <h2>New topic</h2>
        <label>
          <span>Name</span>
          <input ref={nameRef} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Warp shuffle intrinsics" />
        </label>
        <label>
          <span>Cluster</span>
          <select value={clusterId} onChange={(e) => setClusterId(e.target.value)}>
            <option value="">Choose where it belongs</option>
            {graph.domains.map((d) => (
              <optgroup key={d.id} label={d.name}>
                {graph.clusters
                  .filter((c) => c.domainId === d.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="dialog-field">
          <span>Builds on</span>
          {prereqs.length > 0 && (
            <ul className="dialog-picked">
              {prereqs.map((id) => (
                <li key={id}>
                  {titleOf(id)}
                  <button type="button" onClick={() => setPrereqs(prereqs.filter((x) => x !== id))} aria-label={`Remove ${titleOf(id)}`}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a topic it needs first (optional)" aria-label="Find a prerequisite" />
          {matches.length > 0 && (
            <ul className="dialog-matches">
              {matches.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setPrereqs([...prereqs, t.id]);
                      setQuery('');
                    }}
                  >
                    {t.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="dialog-note">It starts as a draft with general objectives; the tutor plans its steps in the first session.</p>
        <div className="dialog-actions">
          <button type="button" className="text-button" onClick={() => close(null)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            Add topic
          </button>
        </div>
      </form>
    </div>
  );
}
