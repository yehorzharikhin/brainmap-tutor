import { describe, expect, it } from 'vitest';
import { normalizeTitle, notOnMap, parseOffMap, stripReplyBlocks } from '../src';

describe('topics from chat (S-72)', () => {
  const reply = 'Bloom filters trade certainty for space.\n\n```offmap\n- Bloom filters\n2. **Cuckoo hashing**\nbloom filter\nCount-min sketch\nHyperLogLog\n```';

  it('reads the offmap block: cleaned, without duplicates, at most three', () => {
    expect(parseOffMap(reply)).toEqual(['bloom filter', 'Cuckoo hashing', 'Count-min sketch']);
    expect(parseOffMap('no block here')).toEqual([]);
    // Still streaming: an unclosed block is read too.
    expect(parseOffMap('text\n```offmap\nTries')).toEqual(['Tries']);
  });

  it('keeps only names the map lacks, by title or id, with plurals folded', () => {
    const graph = { topics: [{ id: 'graph-traversal', title: 'Graph traversal (BFS & DFS)' }, { id: 'tries', title: 'Prefix trees' }] } as never;
    expect(normalizeTitle('Graph Traversals')).toBe('graph traversal');
    expect(notOnMap(['Graph traversal', 'Tries', 'Prefix tree', 'Bloom filters'], graph)).toEqual(['Bloom filters']);
  });

  it('hides the block from what the learner reads', () => {
    expect(stripReplyBlocks(reply)).toBe('Bloom filters trade certainty for space.');
    expect(stripReplyBlocks('a\n```offmap\nTri')).toBe('a');
  });
});
