import { VISUAL_MORE_SAMPLES, VISUAL_SAMPLES, visualBlock } from '@brain/core';
import type { ChatRequest, Delta, Provider } from '../types';

/**
 * A fixed, offline tutor for tests and the demo's browser tests (enabled only
 * with BRAIN_TEST_ROUTES=1 on demo data). It calls real tools, so the whole
 * path (tools, Undo, live push, rendering) is exercised without a model.
 */
export function scriptedProvider(): Provider {
  return {
    id: 'scripted',
    label: 'Scripted (tests)',
    blurb: 'A fixed tutor for automated tests. No model.',
    needsKey: false,
    keepsHistory: false,
    browses: true,
    models: { strong: 'scripted-strong', light: 'scripted-light', choices: ['scripted-strong', 'scripted-light'] },
    async status() {
      return { ready: true, detail: 'Always ready.' };
    },
    async *chat(request: ChatRequest): AsyncIterable<Delta> {
      const topicId = /^Topic: .* \(([a-z0-9-]+)\) ·/m.exec(request.context)?.[1];
      const sibling = /^Same cluster: ([a-z0-9-]+) /m.exec(request.context)?.[1];
      const say = async function* (text: string): AsyncIterable<Delta> {
        for (const word of text.split(/(?<= )/)) yield { type: 'text', text: word };
      };
      if (request.system.startsWith('Connection test from Brain')) {
        yield* say('Ready');
      } else if (request.system.startsWith("You shape a learner's knowledge map") || request.system.startsWith('You connect new topics')) {
        yield* say(`Here is the proposal.\n\n\`\`\`json\n${JSON.stringify(refined(request, scriptedMapChange(request)), null, 1)}\n\`\`\``);
      } else if (request.system.startsWith("You find the exams in a course's material")) {
        // S-183: "Midterm (weeks 1-2)" lines over the listed topics, one week per topic.
        const titles = [...request.user.matchAll(/^\d+\. (.+) \(([a-z0-9-]+)\)$/gm)].map((m) => m[2]!);
        yield* say(JSON.stringify({ exams: scriptedExams(request.user, titles) }));
      } else if (request.system.startsWith('You recommend materials')) {
        // S-231: what a search returned, then four links: three it saw and one it made up (Brain must drop that one).
        const seen = ['https://example.org/mit-ocw/lecture-3', 'https://example.org/youtube/playlist', 'https://example.com/free-chapter.pdf'];
        for (const url of seen) yield { type: 'source', url };
        yield* say(
          JSON.stringify({
            items: [
              { title: 'Lecture 3: the idea in full', url: seen[0], source: 'MIT OpenCourseWare', kind: 'lecture notes', length: '50 min', why: 'Builds the basics you have into the next level.', paid: false },
              { title: 'A short visual series', url: seen[1], source: 'YouTube · a teacher', kind: 'playlist', length: '4 videos, 40 min', why: 'Pictures first, at your pace.', paid: false },
              { title: 'Chapter 2, free online', url: seen[2], source: 'An open textbook', kind: 'book chapter', length: '30 pages', why: 'Worked examples and exercises with answers.', paid: false },
              { title: 'A course that does not exist', url: 'https://example.org/invented/course', source: 'Nowhere', kind: 'course', length: '6 weeks', why: 'Made up.', paid: true },
              { title: 'No link at all', url: '', source: 'Somewhere', kind: 'article', length: '', why: 'Has no address.', paid: false },
            ],
          }),
        );
      } else if (/make (me )?a page/i.test(request.user)) {
        // S-230: a page whose script tries to reach the app's data and its parent; the sandbox must stop both.
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>Probe</title></head><body><h1>A practice sheet</h1><p id="out">checking…</p><script>
const report = (what) => { document.getElementById('out').textContent = what; try { parent.postMessage({ brainPageProbe: what }, '*'); } catch (e) {} };
let parentDoc = 'blocked';
try { parentDoc = parent === window ? 'none' : parent.document ? 'open' : 'blocked'; } catch (e) { parentDoc = 'blocked'; }
fetch('/api/graph').then((r) => r.text()).then((t) => report('graph:' + (t.length > 0 ? 'read' : 'empty') + ' parent:' + parentDoc)).catch(() => report('graph:blocked parent:' + parentDoc));
</script></body></html>`;
        yield* say(`Here is a sheet to practise on.\n\n\`\`\`page title="A practice sheet"\n${html}\n\`\`\`\n\nOpen it and try the first question.`);
      } else if (request.system.startsWith("You plan a short walk")) {
        // S-143: the candidates as given, the first three, with one thing the map lacks.
        const ids = [...request.user.matchAll(/^([a-z0-9-]+) \| /gm)].map((m) => m[1]).slice(0, 3);
        yield* say(JSON.stringify({ title: 'Your walk', topicIds: ids, missing: /quantum/i.test(request.user) ? ['Quantum error correction'] : [] }));
      } else if (request.system.startsWith('You read the end of a study session')) {
        // S-196: a result from another AI: the first candidate, one level up, or the topic a screenshot names.
        const first = /^Candidates:\n([a-z0-9-]+) \| [^|]+ \| (\d)/m.exec(request.user);
        // Like a real model, it reads a study session only where the text shows one (a recipe is not).
        const studied = /\b(learn|learned|studied|practi[cs]ed|went (over|through)|explain|session|quiz|tutor)/i.test(request.user);
        const topic = first && studied ? first[1] : request.images?.length ? 'Graph traversal' : null;
        yield* say(JSON.stringify(topic ? { topic, type: 'learn', minutes: 25, levelAfter: Math.min(3, Number(first?.[2] ?? 0) + 1), struggles: ['Mixed up the order of a queue and a stack'], summary: 'Read from another chat: the basics, with one slip on the order.' } : { topic: null }));
      } else if (request.system.startsWith('You fix visual specs')) {
        // S-292: the repair round: a broken explorer comes back whole; a hopeless one does not.
        yield* say(/hopeless/i.test(request.user) ? 'I cannot fix this.' : JSON.stringify(VISUAL_SAMPLES.explorer));
      } else if (request.system.startsWith('You tune how a tutor')) {
        // The tutor tunes itself (ADR 0022): one small change and one big one.
        yield* say(JSON.stringify({ changes: [{ kind: 'add', text: 'Give a worked example before the definition.', why: 'Asked for examples in three sessions.' }, { kind: 'add', text: 'Skip the check questions on review days.', why: 'Reviews ran long twice.', big: true }] }));
      } else if (request.user.startsWith('Session:')) {
        yield* say(
          // S-126: the first time a level is taught, the tutor plans its steps.
          (/not yet yours/.test(request.context) ? '```steps\n1. Expected value by hand — compute E[X] for a small table\n2. Breadth-first order — say which node a search visits next\n3. Putting both to work — solve a mixed problem without help\n```\n\n' : '') +
          'The big picture first. The expected value of a discrete variable is\n\n$$E[X] = \\sum_i x_i \\, p_i$$\n\nwhere $x_i$ is each outcome and $p_i$ its probability.\n\n' +
            '```visual\n{"kind":"graph","title":"Start at A","nodes":[{"id":"A"},{"id":"B"},{"id":"C"},{"id":"D"}],"edges":[{"from":"A","to":"B"},{"from":"A","to":"C"},{"from":"B","to":"D"}],"start":{"active":["A"]},"steps":[{"caption":"A is visited first.","visited":["A"],"active":["B","C"]}]}\n```\n\n' +
            'In a breadth-first search from A, which node is visited last?',
        );
      } else if (/\[Attached (document|image): /.test(request.user)) {
        const docs = [...request.user.matchAll(/\[Attached document: ([^\]\n(]+?)(?: \(cut short[^\]]*\))?\]\n([^\n]*)/g)].map((m) => `${m[1]} ("${m[2]!.slice(0, 40)}")`);
        const seen = request.images?.length ?? 0;
        yield* say(`I read ${docs.length ? docs.join(' and ') : 'no documents'}${seen ? ` and I see ${seen} image${seen > 1 ? 's' : ''}` : ''}.`);
      } else if (/bloom|which topics/i.test(request.user)) {
        // Topics from chat (S-72): one name off the map, one on it.
        const names = /bloom/i.test(request.user) ? ['Bloom filters', 'Graph traversal'] : ['Graph traversal'];
        yield* say(`A Bloom filter answers "maybe here" or "surely not" with a few hash functions over one bit array.\n\n\`\`\`offmap\n${names.join('\n')}\n\`\`\``);
      } else if (/show me code/i.test(request.user)) {
        // S-153: code in a fenced block with its language.
        yield* say('A breadth-first search keeps a queue:\n\n```cpp\n#include <queue>\n// visit every node once\nvoid bfs(int start) {\n  std::queue<int> q;\n  q.push(start);\n}\n```\n\nThe queue is what makes it breadth-first.');
      } else if (/show me a lab/i.test(request.user)) {
        // S-156: one mini-lab, with a sentence around it.
        yield* say(`Move the two arrows yourself and watch the number.\n\n${visualBlock(VISUAL_SAMPLES['mini-lab'])}\n\nWhat is the angle when the dot product is zero?`);
      } else if (/show me a (broken|hopeless) explorer/i.test(request.user)) {
        // S-292: the owner's bug: stages without their panel (the panel's fields written on the stage).
        const hopeless = /hopeless/i.test(request.user);
        const plot = { kind: 'plot-lab', x: { min: -3, max: 3 }, series: [{ label: 'f', fn: 'x^2' }] };
        const stages = [
          { title: 'The slope', text: 'Where the curve falls.', ...plot },
          hopeless ? { title: 'One step', text: 'A step downhill.', panel: plot } : { title: 'One step', text: 'A step downhill.', ...plot },
          hopeless ? { title: 'Many steps', text: 'Steps add up.', panel: { kind: 'array', items: [3, 2, 1] } } : { title: 'Many steps', text: 'Steps add up.', kind: 'array', items: [3, 2, 1] },
        ];
        yield* say(`Here is all of it.\n\n\`\`\`visual\n${JSON.stringify({ kind: 'explorer', title: hopeless ? 'A hopeless explorer' : 'Descent', stages })}\n\`\`\`\n\nWhich stage surprised you?`);
      } else if (/show me the plane and the circuit cases/i.test(request.user)) {
        // 8C: a reflection (orientation flipped), a rotation (no real eigen-direction), a circuit with a group.
        const flip = { kind: 'transform', title: 'A reflection', matrix: [[0, 1], [1, 0]], show: { basis: true, square: true, eigen: true, det: true } };
        const turn = { kind: 'transform', title: 'A quarter turn', params: [{ id: 'a', label: 'angle', min: 0, max: 180, step: 5, value: 90 }], matrix: [['cos(a*pi/180)', '-sin(a*pi/180)'], ['sin(a*pi/180)', 'cos(a*pi/180)']], interp: 'rotate', show: { basis: true, square: true, eigen: true, det: true } };
        const sig = { kind: 'computation-graph', title: 'A sigmoid, gate by gate', params: [{ id: 'w', label: 'w', min: -3, max: 3, step: 0.1, value: 2 }, { id: 'x', label: 'x', min: -3, max: 3, step: 0.1, value: -1 }], nodes: [{ id: 'w', op: 'input', param: 'w' }, { id: 'x', op: 'input', param: 'x' }, { id: 'z', op: 'mul', of: ['w', 'x'] }, { id: 'nz', op: 'neg', of: ['z'] }, { id: 'e', op: 'exp', of: ['nz'] }, { id: 'one', op: 'const', value: 1 }, { id: 'd', op: 'add', of: ['one', 'e'] }, { id: 's', op: 'div', of: ['one', 'd'], label: 'σ' }], output: 's', groups: [{ of: ['nz', 'e', 'one', 'd', 's'], label: 'sigmoid' }] };
        yield* say(`A reflection.\n\n${visualBlock(flip)}\n\nA turn.\n\n${visualBlock(turn)}\n\nAnd a sigmoid gate by gate.\n\n${visualBlock(sig)}`);
      } else if (/show me the probability modes/i.test(request.user)) {
        // 8C: the distribution lab's other modes: a tail area and a test with a base rate.
        const tail = { kind: 'distribution-lab', title: 'How surprising is z = 2.1?', mode: 'tail', dist: { type: 'normal', mu: 0, sigma: 1, label: 'the null' }, params: [{ id: 'z', label: 'z', min: 0, max: 3.5, step: 0.05, value: 2.1 }], tail: { side: 'two', at: 'z', label: 'p' } };
        const icons = { kind: 'distribution-lab', title: 'A positive test', mode: 'icons', icons: { total: 1000, prior: 0.01, hit: 0.9, falseAlarm: 0.09, labels: ['has it', 'tests positive'] } };
        yield* say(`The p-value is the shaded area.\n\n${visualBlock(tail)}\n\nAnd the base rate as people.\n\n${visualBlock(icons)}\n\nHow many positives have it?`);
      } else if (/show me the whole/i.test(request.user)) {
        // S-215: the large visual, a whole concept in stages.
        yield* say(`Here is all of it, one stage at a time.\n\n${visualBlock(VISUAL_SAMPLES.explorer)}\n\nWhich step size came down fastest?`);
      } else if (/show me more visuals/i.test(request.user)) {
        yield* say(`Two more.\n\n${Object.values(VISUAL_MORE_SAMPLES).map((spec) => visualBlock(spec)).join('\n\nAnd:\n\n')}`);
      } else if (/show me every visual/i.test(request.user)) {
        yield* say(`Here is one of each kind.\n\n${Object.values(VISUAL_SAMPLES).map((spec) => visualBlock(spec)).join('\n\nNext:\n\n')}`);
      } else if (/end the session/i.test(request.user)) {
        // S-73: the result rides in the reply; the app records it.
        yield* say(
          'That is the session: expected value and a first breadth-first question. What you showed is saved.\n\n```session\n' +
            JSON.stringify({ topicId, type: 'learn', levelAfter: 1, fsrsRating: 'good', summary: 'Scripted session: expected value and a first BFS question.' }) +
            '\n```\n\n```note\n## Basics\n\n### Key ideas\n- $E[X] = \\sum_i x_i p_i$\n```',
        );
      } else if (/^skip/i.test(request.user)) {
        // S-75: a skip marks what the learner knows and points at the next topic, in one reply.
        yield* say(
          `Skipping that, you know it. On to the next part.\n\n\`\`\`brain\n${JSON.stringify({ known: sibling ? [{ topic: sibling, level: 2 }] : [], remember: 'Knows the basics already; skip them.', ...(sibling ? { next: sibling } : {}) })}\n\`\`\``,
        );
      } else {
        // The learner answered the check: the step they were on is shown (S-126).
        const said = request.user.replace(/\n*\[Note from the app[\s\S]*$/, '').slice(0, 80);
        yield* say(`Right: D is last, because it is two steps from A. You said: ${said}\n\n\`\`\`brain\n{"step": 1}\n\`\`\``);
      }
      yield { type: 'usage', model: request.model, usage: { inputTokens: 1200, outputTokens: 80, cacheReadTokens: 3000, cacheWriteTokens: 0, costUsd: null } };
    },
  };
}

/** Canned map proposals for the browser tests, chosen by words in the request. */
/** A redraft asked for "fewer topics" drops the last topic of the draft (S-64 tests). */
function refined(request: ChatRequest, change: Record<string, unknown>): Record<string, unknown> {
  if (!/The learner wants it changed: [^\n]*fewer/i.test(request.user) || !Array.isArray(change.topics)) return change;
  return { ...change, topics: change.topics.slice(0, -1) };
}

function scriptedMapChange(request: ChatRequest): Record<string, unknown> {
  const text = request.user.toLowerCase();
  const context = request.context;
  // The compact outline (mapper.ts): `domain "Name": cluster "Name" n; …`, then `cluster: topic Title [W]; …`.
  const domainLines = [...context.matchAll(/^([a-z0-9-]+) "(.+?)": (.*)$/gm)];
  const clusterLines = domainLines.flatMap((m) => [...m[3]!.matchAll(/([a-z0-9-]+) "(.+?)" \d+/g)].map((c) => ({ id: c[1]!, name: c[2]! })));
  const topicPart = context.split('Topics in the clusters that matter here')[1] ?? '';
  const topicLines = [...topicPart.matchAll(/^[a-z0-9-]+: (.*)$/gm)].flatMap((m) => m[1]!.split('; ').map((e) => e.split(' ')[0]!));
  if (/do not connect to the map yet/.test(request.user)) {
    const first = /^- (.+?)(:|$)/m.exec(request.user)?.[1];
    const anchor = topicLines[0];
    return { links: first && anchor ? [{ from: anchor, to: first }] : [] };
  }
  if (/no map yet/i.test(context)) {
    const robots = /robot/.test(text);
    return {
      summary: robots ? 'A first map around robotics, with the maths and programming under it.' : 'A broad first map to start from.',
      domains: [{ name: 'Foundations' }, ...(robots ? [{ name: 'Robotics' }] : [{ name: 'Everyday Skills' }])],
      clusters: [
        { name: 'Programming Basics', domain: 'Foundations' },
        { name: 'Core Maths', domain: 'Foundations' },
        robots ? { name: 'Robot Motion', domain: 'Robotics' } : { name: 'Money', domain: 'Everyday Skills' },
      ],
      topics: [
        // S-308: a first map estimates a level for every topic, as the real brief asks.
        { title: 'Python basics', cluster: 'Programming Basics', summary: 'Variables, loops and functions in Python.', level: /python/.test(text) ? 2 : 1 },
        { title: 'Data structures', cluster: 'Programming Basics', prereqs: ['Python basics'], level: /python/.test(text) ? 1 : 0 },
        { title: 'Algebra refresher', cluster: 'Core Maths', level: 1 },
        { title: 'Vectors and matrices', cluster: 'Core Maths', prereqs: ['Algebra refresher'], level: 0 },
        ...(robots
          ? [
              { title: 'Coordinate frames', cluster: 'Robot Motion', prereqs: ['Vectors and matrices'], level: 0 },
              { title: 'Forward kinematics', cluster: 'Robot Motion', prereqs: ['Coordinate frames'], level: 0 },
              { title: 'PID control', cluster: 'Robot Motion', prereqs: ['Algebra refresher'], level: 0 },
            ]
          : [
              { title: 'Budgeting', cluster: 'Money', level: 1 },
              { title: 'Index funds', cluster: 'Money', prereqs: ['Budgeting'], level: 0 },
            ]),
      ],
    };
  }
  if (/biology/.test(text)) {
    const bio = clusterLines.filter((c) => /bio|cell|gene|evolution|ecolog|life|organism/i.test(c.name));
    return { summary: 'Biology becomes its own domain.', domains: [{ name: 'Biology' }], moves: bio.map((c) => ({ cluster: c.id, to: 'Biology' })) };
  }
  if (/sales/.test(text)) {
    return {
      summary: 'Adds sales as a new area, from finding customers to closing.',
      domains: [{ name: 'Commerce' }],
      clusters: [{ name: 'Sales', domain: 'Commerce' }],
      topics: [
        { title: 'Customer discovery', cluster: 'Sales' },
        { title: 'Prospecting', cluster: 'Sales', prereqs: ['Customer discovery'] },
        { title: 'Sales calls', cluster: 'Sales', prereqs: ['Prospecting'] },
        { title: 'Negotiation and closing', cluster: 'Sales', prereqs: ['Sales calls'] },
      ],
    };
  }
  if (/gpu compiler/.test(text)) {
    const cs = domainLines.find((m) => /^(cs|[a-z0-9-]*comput[a-z0-9-]*)$/.test(m[1]!))?.[1] ?? 'cs';
    return {
      summary: 'A cluster on GPU compilers.',
      clusters: [{ name: 'GPU Compilers', domain: cs }],
      topics: [
        { title: 'GPU execution model', cluster: 'GPU Compilers' },
        { title: 'Intermediate representations', cluster: 'GPU Compilers' },
        { title: 'Kernel fusion', cluster: 'GPU Compilers', prereqs: ['GPU execution model', 'Intermediate representations'] },
        { title: 'Triton and MLIR', cluster: 'GPU Compilers', prereqs: ['Kernel fusion'] },
      ],
    };
  }
  // A course (A25): each "Week N: Title" line of the syllabus is a topic; titles already on the map are covered, the rest are new.
  if (/The learner is taking a course/.test(request.user)) {
    const title = /called "([^"]+)"/.exec(request.user)?.[1] ?? 'Scripted course';
    const weeks = [...request.user.matchAll(/^Week \d+[:.] (.+)$/gm)].map((m) => m[1]!.trim());
    const onMap = new Map([...context.matchAll(/([a-z0-9-]+) ([^;\n\[]+?)(?: \[[A-Za-z]+\])?(?=;|$)/gm)].map((m) => [m[2]!.trim().toLowerCase(), m[1]!]));
    const covers = weeks.filter((w) => onMap.has(w.toLowerCase())).map((w) => onMap.get(w.toLowerCase())!);
    const fresh = weeks.filter((w) => !onMap.has(w.toLowerCase()));
    const domain = domainLines.find((m) => /math/.test(m[1]!))?.[1] ?? domainLines[0]?.[1] ?? 'x';
    return {
      summary: `Adds ${title}: ${fresh.length} new topics, ${covers.length} already on your map.`,
      clusters: fresh.length ? [{ name: title, domain }] : [],
      topics: fresh.map((t, i) => ({ title: t, cluster: title, prereqs: i > 0 ? [fresh[i - 1]] : covers.slice(0, 1) })),
      course: { title, summary: `The course ${title}, from its syllabus.`, covers, exams: scriptedExams(request.user, weeks) },
    };
  }
  // Topics from chat (S-72): the names asked for, linked to the topic being learned.
  const fromChat = /These came up while learning ([a-z0-9-]+) "/.exec(request.user);
  if (fromChat) {
    const names = (/Add to my map: (.+?)\.?$/m.exec(request.user)?.[1] ?? '').split(/, | and /).filter(Boolean);
    const anchor = fromChat[1]!;
    return { summary: `Adds ${names.join(', ')} next to what you are learning.`, topics: names.map((title) => ({ title, cluster: anchorCluster(request, anchor), prereqs: [anchor] })) };
  }
  if (/next topics that build on/i.test(text)) {
    const cluster = /cluster ([a-z0-9-]+) \(/.exec(request.user)?.[1] ?? clusterLines[0]?.id;
    return {
      summary: 'Three next steps beyond what you know here.',
      topics: [
        { title: 'Further study one', cluster, prereqs: topicLines.slice(0, 1) },
        { title: 'Further study two', cluster, prereqs: ['Further study one'] },
        { title: 'Further study three', cluster },
      ],
    };
  }
  if (/<document/.test(request.user)) {
    const existing = topicLines[0];
    return {
      summary: 'Adds what your notes cover.',
      updates: existing ? [{ topic: existing, objectives: ['Work through the examples from your notes'], interest: true, level: 1 }] : [],
      topics: [{ title: 'Notes topic', cluster: clusterLines[0]?.id ?? 'x', prereqs: existing ? [existing] : [] }],
    };
  }
  return { summary: 'A small addition.', clusters: [{ name: 'New Ideas', domain: domainLines[0]?.[1] ?? 'x' }], topics: [{ title: 'First idea', cluster: 'New Ideas' }] };
}

/** The cluster of a topic in the compact outline ("cluster-id: topic-id Title; …"). */
function anchorCluster(request: ChatRequest, topicId: string): string {
  for (const line of request.context.split('\n')) {
    const m = /^([a-z0-9-]+): (.*)$/.exec(line);
    if (m && m[2]!.split('; ').some((entry) => entry.startsWith(`${topicId} `))) return m[1]!;
  }
  return topicId;
}

/** S-183: "Midterm (weeks 1-2), 2026-12-10" lines of a syllabus become exams over those weeks' topics. */
function scriptedExams(text: string, weeks: string[]) {
  return [...text.matchAll(/^((?:Midterm|Final)[^(\n]*?)\s*\(weeks? (\d+)\s*-\s*(\d+)\)(?:,\s*(\d{4}-\d{2}-\d{2}))?/gim)].map((m) => ({
    title: m[1]!.trim(),
    scope: `weeks ${m[2]}-${m[3]}`,
    ...(m[4] ? { date: m[4] } : {}),
    covers: weeks.slice(Number(m[2]) - 1, Number(m[3])),
  }));
}
