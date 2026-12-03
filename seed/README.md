# Seed graph

The generic starting graph: domains, clusters, topics, edges, level objectives
and time estimates. It contains no learner data. It is imported into the local
database on first run; after that the graph grows inside the app.

```
seed/
  INDEX.md                 every topic id, grouped by domain and cluster
  <domain>/_domain.yaml    id, name, hue, order, description, ordered cluster list
  <domain>/<cluster>.yaml  the cluster's topics
```

Validate with `pnpm seed:check` (whole seed) or `pnpm seed:check <file>...`
(completeness of those cluster files; structure is still checked globally).

## Topic format

```yaml
cluster: computer-architecture
name: "Computer Architecture"
domain: cs
topics:
  - id: cpu-caches
    title: "Cache hierarchy and locality"
    kind: concept
    summary: "How L1/L2/L3 caches trade size for latency, and why access patterns dominate real performance."
    tags: [hardware, memory, performance]
    prereqs: ["data-representation"]
    helpful: ["assembly-reading"]
    bridges: ["cuda-memory-hierarchy"]
    levels:
      - estHours: 1.5
        objectives:
          - "Explain why a cache hierarchy exists and what each level trades off"
          - "Describe cache lines, sets and associativity"
          - "Predict which of two simple loops has better spatial locality"
        checkQuestions:
          - "Why is iterating a matrix row by row usually faster than column by column?"
          - "What happens, step by step, on an L1 miss that hits in L2?"
      - estHours: 4
        objectives:
          - "Compute set index, tag and offset for a given cache geometry"
          - "Classify misses as cold, capacity or conflict in a real access trace"
          - "Restructure a hot loop (blocking, layout change) and measure the effect"
        checkQuestions:
          - "A 32 KiB 8-way cache has 64-byte lines. How many sets, and which address bits pick the set?"
          - "Your profiler shows a high L1 miss rate in a linked-list traversal. What do you change and why?"
      - estHours: 8
        objectives:
          - "Design data layouts for a workload with given access patterns and justify them"
          - "Reason about prefetchers, TLB reach and cache effects together"
          - "Teach cache behaviour using a concrete trace and its miss classification"
        checkQuestions:
          - "When does structure-of-arrays lose to array-of-structures? Give a workload."
          - "A power-of-two stride makes your benchmark 5x slower. Explain the mechanism and two fixes."
```

### Fields

| Field | Rule |
|---|---|
| `id`, `title` | Unique kebab-case id; short title. |
| `root` | `true` only for a topic with no prerequisites on purpose. |
| `tier` | `advanced` for the hard end of a cluster; omit for core topics. |
| `kind` | `concept` (an idea to understand), `skill` (something you do), or `project`. |
| `summary` | One sentence, at most ~25 words: what it is and why it matters. |
| `tags` | 2-4 lowercase kebab-case tags. |
| `prereqs` | Blocking prerequisites, in shorthand (below). |
| `helpful` | 0-2 topic ids that make this easier but never block it. Not already a prereq. |
| `bridges` | 0-2 topic ids in a *different domain* with a real connection: the same mathematics, the same mechanism, or a direct application. |
| `levels` | Exactly three entries: L1, L2, L3. |

### Prerequisite shorthand

| Form | Meaning |
|---|---|
| `id` | Need `id` at Basics (1) to start, and at Solid (2) to go past Basics. |
| `id@R` | Need `id` at level R to start. Nothing more later. |
| `id@R>T` | Need `id` at level R before starting level T of this topic. |

Prerequisite edges must form a DAG. Every topic needs at least one prerequisite
unless it is marked `root: true`, and no topic may be left without any edge.

## Levels

Every topic defines all three, so stopping at any level is a clear choice.

- **L1 Basics** — can explain the core idea and intuition, recognise where it
  applies, follow a worked example.
- **L2 Solid** — can solve standard problems alone, implement it, avoid the
  common mistakes.
- **L3 Mastered** — can apply it in unfamiliar settings, connect it to other
  topics, explain trade-offs, teach it.

Per level:

- `objectives`: 3-5 (3 is the norm). Observable and specific to this topic,
  starting with a verb. "Understand X" is not an objective.
- `checkQuestions`: 2-4 (2 is the norm). Concrete, answerable aloud in one to
  three minutes, never yes/no, and worded so they do not give the answer away.
  L1 asks to explain or recognise; L2 to solve, compute, implement or debug; L3
  to transfer, weigh a trade-off, handle an edge case or design something.
- `estHours`: hours to get from the previous level to this one for a capable
  learner who has the prerequisites. Bounds: L1 at most 3, L2 at most 12, L3 at
  most 20. A topic that needs more should be split.

## Quality bar

- Write for a capable adult. No filler, no motivational language.
- Prefer implementation-level specifics over generalities: real numbers, real
  mechanisms, real failure modes.
- Objectives and questions at different levels must differ in kind, not just in
  wording.
- Keep everything generic: no references to a particular person, school,
  employer or location.
