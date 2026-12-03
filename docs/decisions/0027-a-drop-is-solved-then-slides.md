# 0027. A drop is solved at once, then slides; nothing else moves

- Date: 2026-11-29
- Status: Accepted (replaces the release part of the S-223 / S-252 group physics)

## Context
After a cluster or a domain was let go, `groupStep` ran for up to 3 s and
eased overlaps apart a little each frame, with caps so that the rest of the
map stayed still: a neighbour parted by at most half its radius (48 units),
the group put down gave way by at most 60 units, and any overlap left stayed.
A whole domain dropped onto another (Mathematics onto Computer Science) stayed
inside it: 32 cluster overlaps were left on the demo map, and the per-frame
pushes reversed direction (21 reversals) while it settled (S-258).

## Decision
- On release `planDrop` (`app/src/graph/forces.ts`) solves where everything
  ends, once, on a copy (`solveDrop`): every overlap, gaps included (46 within
  a domain, 90 between domains), is taken apart pair by pair along the line
  between the two bodies' centres until none is left. A body is the group put
  down, a cluster, or, when a whole domain was put down, a whole other domain
  it meets, so domains part whole and never interleave.
- Who moves: what the group landed on gives way by up to 60 units, or 35% of
  a deeper overlap, and the group put down takes the rest. Landed deep inside
  (centres closer than half the smaller body), the two part along the way the
  group travelled: what it landed on is pushed on, and the group backs out
  where it came from, which is free since it just left it. What a pushed body
  then runs into shares that overlap half and half, so a chain fades and
  presses back on the group put down instead of shoving the map along. Only an
  overlap a move made counts: clusters that stood close before keep standing
  so, and a cluster that never overlaps anything does not move.
- Topics ride with their cluster; a dot that would land on another steps aside
  (and only such a dot). `GraphCanvas.slide` moves exactly those clusters and
  dots in one eased, straight move of 450 to 900 ms, then saves the layout.
- Once the pointer is up, nothing is nudged any more while the group finishes
  its glide: the plan decides.
- The pull back of a group put down far away (a cluster to `GROUP.slack` from
  its siblings, a domain to `GROUP.reach` from its neighbours) is part of the
  solve, as far as it presses into nothing.

## Alternatives considered
- Keeping the per-frame parting and raising its caps: a domain inside another
  needs hundreds of units; per-frame pushes that large overshoot and bounce,
  and capped ones leave the overlap.
- A short re-heated simulation of clusters: moves everything a little, which
  is what the owner rejects.

## Consequences
- After any drop no clusters overlap (gaps kept), the motion is monotone (no
  overshoot, no reversal), and every topic of an uninvolved cluster keeps its
  exact coordinates. `app/test/forces.test.ts` (S-258) and
  `e2e/z-drop.spec.ts` check it; `scripts/fps.mjs` measures the slide.
- The solve runs once, at release: about 10 ms for the demo map's 106
  clusters (more on the first drop of a visit, before the code is warm); the
  slide itself costs less per frame than a drag.
- Chains are allowed, so a domain dropped into the middle of a crowded map can
  move its neighbours' neighbours (on the demo map, Mathematics dropped onto
  Computer Science also moves AI, Quant and Entrepreneurship a little); the
  halving at each link and the group put down taking the larger share keep it
  short.
