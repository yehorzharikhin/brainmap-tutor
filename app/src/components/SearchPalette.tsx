import { fuzzyScore } from '@brain/core';
import { Command } from 'cmdk';
import { useEffect, useMemo, useState } from 'react';
import { levelLabel } from '../lib/format';
import { useMapEdit } from '../lib/mapedit';
import { useApp } from '../lib/store';
import { Icon } from './Icon';
import { LevelMark } from './LevelMark';

/**
 * Search over the whole map, forgiving typos (S-137): domains, clusters and topics, each in its
 * group (S-190). A topic glides the map to it and opens its card; a domain or a cluster is
 * focused on the map, as a click on its name does.
 */
export function SearchPalette() {
  const open = useApp((s) => s.searchOpen);
  const setOpen = useApp((s) => s.setSearchOpen);
  const graph = useApp((s) => s.graph);
  const select = useApp((s) => s.select);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const { domains, clusters, topics } = useMemo(() => {
    if (!graph) return { domains: [], clusters: [], topics: [] };
    const clusterById = new Map(graph.clusters.map((c) => [c.id, c]));
    const domainName = new Map(graph.domains.map((d) => [d.id, d.name]));
    const counts = new Map<string, number>();
    for (const t of graph.topics) counts.set(t.clusterId, (counts.get(t.clusterId) ?? 0) + 1);
    return {
      domains: graph.domains
        .filter((d) => (graph.domainStats[d.id]?.total ?? 0) > 0)
        .map((d) => ({ id: d.id, title: d.name, meta: `${graph.domainStats[d.id]?.total ?? 0} topics` })),
      clusters: graph.clusters
        .filter((c) => (counts.get(c.id) ?? 0) > 0)
        .map((c) => ({ id: c.id, title: c.name, domainId: c.domainId, meta: domainName.get(c.domainId) ?? '' })),
      topics: graph.topics.map((t) => {
        const cluster = clusterById.get(t.clusterId);
        return {
          id: t.id,
          title: t.title,
          clusterName: cluster?.name ?? '',
          domainId: cluster?.domainId ?? '',
          keywords: [cluster?.name ?? '', ...t.tags],
          mastery: graph.mastery[t.id],
        };
      }),
    };
  }, [graph]);

  const focus = (kind: 'domain' | 'region', id: string) => {
    setOpen(false);
    const app = useApp.getState();
    app.select(null);
    app.navigate('graph');
    app.setScope({ kind, id, fly: true });
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Find on the map"
      className="palette"
      loop
      // The value is a unique key; the name to match is the first keyword, the rest count for less.
      // A domain or cluster needs a whole word (a typo allowed), not a loose run of letters.
      filter={(value, search, keywords = []) => {
        // S-211: "Add …" is always the last answer, so it is the first (and only) one when nothing matches.
        if (value === 'add') return search.trim().length >= 3 ? 0.0001 : 0;
        const score = fuzzyScore(search, keywords[0] ?? '', keywords.slice(1));
        // A topic needs a fair match too (R2b: "bayes" no longer lists "Vector spaces, bases…").
        return score >= (value.startsWith('t:') ? 0.3 : 0.4) ? score : 0;
      }}
    >
      <Command.Input placeholder="Find…" className="palette-input" aria-label="Find a topic, cluster or domain" value={query} onValueChange={setQuery} />
      <Command.List className="palette-list">
        <Command.Empty className="palette-empty">Nothing matches. Try fewer or different words.</Command.Empty>
        <Command.Group heading="Domains" className="palette-group">
          {domains.map((d) => (
            <Command.Item key={d.id} value={`d:${d.id}`} keywords={[d.title]} className="palette-item" onSelect={() => focus('domain', d.id)}>
              <span className="palette-kind" style={{ color: `var(--d-${d.id}, var(--ink-2))` }}>
                <Icon name="map" size={16} />
              </span>
              <span className="palette-title">{d.title}</span>
              <span className="palette-meta">{d.meta}</span>
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Clusters" className="palette-group">
          {clusters.map((c) => (
            <Command.Item key={c.id} value={`c:${c.id}`} keywords={[c.title, c.meta]} className="palette-item" onSelect={() => focus('region', c.id)}>
              <span className="palette-kind" style={{ color: `var(--d-${c.domainId}, var(--ink-2))` }}>
                <Icon name="cluster" size={16} />
              </span>
              <span className="palette-title">{c.title}</span>
              <span className="palette-meta">{c.meta}</span>
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Topics" className="palette-group">
          {topics.map((item) => (
            <Command.Item
              key={item.id}
              value={`t:${item.id}`}
              keywords={[item.title, ...item.keywords]}
              className="palette-item"
              onSelect={() => {
                setOpen(false);
                select(item.id, { fly: true });
              }}
            >
              <span className="palette-kind">
                <LevelMark level={item.mastery?.level ?? 0} size={18} color={`var(--d-${item.domainId}, var(--ink-2))`} label={false} />
              </span>
              <span className="palette-title">{item.title}</span>
              <span className="palette-meta">{item.clusterName}</span>
              <span className="palette-level">{levelLabel(item.mastery?.level ?? 0)}</span>
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Item
          value="add"
          className="palette-item palette-add"
          onSelect={() => {
            setOpen(false);
            useMapEdit.getState().openFromChat([query.trim()]);
          }}
        >
          <span className="palette-kind">
            <Icon name="plus" size={16} />
          </span>
          <span className="palette-title">Add “{query.trim()}”</span>
        </Command.Item>
      </Command.List>
    </Command.Dialog>
  );
}
