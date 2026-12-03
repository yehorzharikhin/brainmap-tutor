import { VISUAL_LABELS, VISUAL_SAMPLES as SPECS, parseVisual, type VisualSpec } from '@brain/core';
import { useState } from 'react';
import { ConnectAi } from '../components/ConnectAi';
import { LevelControl, LevelMark } from '../components/LevelMark';
import { PinnedExam } from '../components/MapCourses';
import { TuneRow } from '../components/TuneLog';
import { UsageSummary } from '../components/UsageSummary';
import type { GraphView } from '../lib/api';
import type { PeriodUse, UsagePeriods } from '../lib/learn';
import { Building } from '../components/Building';
import { Icon, IconButton, ICON_NAMES } from '../components/Icon';
import { MicButton } from '../components/MicButton';
import { RichText } from '../components/RichText';
import { PageCard } from '../components/TutorPages';
import { VisualFrame } from '../visuals/Visual';
import { VisualVerdict } from '../visuals/Verdict';
import { MenuButton } from '../components/Menu';
import { UploadMenu } from '../components/UploadMenu';
import { FileList } from '../components/NoteFiles';
import { SheetSetup } from '../components/ExamPrep';
import { ThemePicker } from '../components/ThemePicker';
import { useApp } from '../lib/store';
import { THEMES, themeOf, type MotionLevel, type ThemeId } from '../lib/themes';
import type { TopicFile } from '../lib/upload';

/** A tutor message with inline and display math, as the Learn screen shows it. */
const TUTOR_SAMPLE = `The expected value weighs each outcome $x_i$ by its probability $p_i$:

$$E[X] = \\sum_i x_i \\, p_i$$

For a fair die that is

$$\\begin{aligned} E[X] &= \\tfrac{1}{6}(1 + 2 + \\dots + 6) \\\\ &= 3.5 \\end{aligned}$$

**Question.** Why can $E[X]$ be a value the die never shows?`;

/** One of each visual kind, with steps, plus a broken spec. */
const VISUAL_SAMPLES = [
  '```visual',
  JSON.stringify({ kind: 'graph', title: 'Breadth-first search from A', nodes: ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({ id })), edges: [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'], ['D', 'E'], ['C', 'F']].map(([from, to]) => ({ from, to })), start: { active: ['A'] }, steps: [{ caption: 'A is done; its neighbours B and C join the queue.', visited: ['A'], active: ['B', 'C'], edges: [['A', 'B'], ['A', 'C']], labels: { B: 'd=1', C: 'd=1' } }, { caption: 'B and C are done; D and F are next.', visited: ['A', 'B', 'C'], active: ['D', 'F'], edges: [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'F']], labels: { D: 'd=2', F: 'd=2' } }] }),
  '```',
  '```visual',
  JSON.stringify({ kind: 'plot', title: 'Two growth rates', x: { label: 'n', min: 0, max: 6 }, y: { label: 'steps' }, series: [{ label: 'n log n', fn: 'x*ln(x+1)' }, { label: 'n^2 / 2', fn: 'x^2/2' }], marks: [{ x: 0, y: 0, label: 'origin' }] }),
  '```',
  '```visual',
  JSON.stringify({ kind: 'array', title: 'One pass of insertion sort', items: [5, 2, 8, 1, 9], start: { pointers: [{ label: 'i', index: 1 }] }, steps: [{ caption: '2 moves left of 5.', items: [2, 5, 8, 1, 9], highlight: [0, 1], done: [], pointers: [{ label: 'i', index: 2 }] }] }),
  '```',
  '```visual',
  '{"kind":"graph","nodes":[{"id":"A"}],"edges":[{"from":"A","to":"Z"}]}',
  '```',
].join('\n');

/** S-215: the large visual, a whole concept in stages. */
const EXPLORER_SAMPLE = ['```visual', JSON.stringify(SPECS.explorer), '```'].join('\n');

/** A22: the sketch style on a few kinds, and a composite mixing a precise and a sketched panel linked by one slider. */
const SKETCHES: Array<[string, unknown]> = [
  ['Sketch · State machine', { ...SPECS['state-machine'], style: 'sketch' }],
  ['Sketch · Graph', { ...SPECS.graph, style: 'sketch' }],
  ['Sketch · Zoom stack', { ...SPECS['zoom-stack'], style: 'sketch' }],
  [
    'Linked panels · a precise plot and a sketched model, one slider',
    {
      kind: 'composite',
      title: 'Exponential growth, two ways',
      layout: 'row',
      params: [{ id: 'r', label: 'Rate', min: 0, max: 0.5, step: 0.01, value: 0.2 }],
      panels: [
        { kind: 'plot-lab', title: 'The curve', x: { label: 't', min: 0, max: 10 }, series: [{ label: 'e^(rt)', fn: 'exp(r*x)' }] },
        { kind: 'explorable', title: 'The numbers', style: 'sketch', params: [{ id: 'T', label: 'Time', min: 0, max: 10, value: 5 }], readouts: [{ label: 'Grows by', expr: 'exp(r*T)', unit: '×', digits: 2 }, { label: 'Doubles every', expr: 'ln(2)/max(r,0.001)', digits: 1 }] },
      ],
    },
  ],
];

const SHEETS = [
  { palette: 'chart', theme: 'dark', name: 'Warm dark' },
  { palette: 'chart', theme: 'light', name: 'Warm light' },
  { palette: 'graphite', theme: 'dark', name: 'Black' },
  { palette: 'graphite', theme: 'light', name: 'White' },
  { palette: 'earth', theme: 'dark', name: 'Brown' },
  { palette: 'earth', theme: 'light', name: 'Lime' },
] as const;

const SCALE = [48, 32, 24, 18, 15, 13, 12];
/** The sample "one moment" screen has been drawing for a little while. */
/** S-226: three topics for the pinned exam's sample: Solid, Basics, New. */
const EXAM_GRAPH = {
  mastery: { a: { eff: 2, r: 0.95 }, b: { eff: 1, r: 1 }, c: { eff: 0, r: 1 } },
  topics: [
    { id: 'a', hours: [1, 1, 1] },
    { id: 'b', hours: [1, 1, 1] },
    { id: 'c', hours: [1, 1, 1] },
  ],
} as unknown as GraphView;

const STARTED = Date.now() - 42_000;

const use = (from: string, inputTokens: number, outputTokens: number, costUsd: number | null, plan: boolean): PeriodUse => ({
  from,
  inputTokens,
  outputTokens,
  cachedTokens: Math.round(inputTokens * 0.7),
  calls: Math.round(outputTokens / 900),
  costUsd,
  costPartial: false,
  planUsd: plan ? 1.2 : null,
  plan,
  models: [{ providerId: 'anthropic', model: 'claude-sonnet-5', plan: false, inputTokens, outputTokens, cachedTokens: Math.round(inputTokens * 0.7), calls: Math.round(outputTokens / 900), costUsd }],
});
/** S-195: an API key today, a plan used earlier in the week. */
const USAGE_SAMPLE: UsagePeriods = { today: use('2026-11-28', 78_000, 2_400, 0.1, false), week: use('2026-11-23', 1_200_000, 21_000, 0.35, true), month: use('2026-11-01', 3_000_000, 54_000, 0.36, true) };

/** One sheet of the style guide: every token and component in one palette and mode. */
function Sheet({ palette, theme, name }: (typeof SHEETS)[number]) {
  const [level, setLevel] = useState(2);
  const [used, setUsed] = useState(true);
  return (
    <section className="ds-sheet" data-palette={palette} data-theme={theme}>
      <h2 className="ds-name">{name}</h2>

      <div className="ds-swatches">
        {['--bg', '--surface', '--ink', '--contour', '--pencil', '--accent'].map((token) => (
          <span key={token}>
            <i style={{ background: `var(${token})` }} />
            <span className="mono">{token.slice(2)}</span>
          </span>
        ))}
      </div>

      <h3>Type</h3>
      <div className="ds-type">
        {SCALE.map((px) => (
          <p key={px} style={{ fontSize: px, fontWeight: px >= 24 ? 700 : 400, letterSpacing: px >= 24 ? '-0.03em' : 0, lineHeight: 1.15 }}>
            <span className="mono">{px}</span>
            {px >= 24 ? 'Virtual memory and paging' : 'How per-process address spaces are built from pages.'}
          </p>
        ))}
        <p className="ds-letter">COMPUTER SCIENCE</p>
        <p className="mono">0123456789 &nbsp; 2 h &nbsp; 38:12 &nbsp; recall 28%</p>
      </div>

      <h3>Actions</h3>
      <div className="ds-row">
        <button className="btn btn-primary btn-large">Start session</button>
        <button className="btn btn-primary">Review</button>
        <button className="btn btn-primary" disabled>
          Send
        </button>
        <button className="btn">Paste a result</button>
        <button className="text-button">I know this</button>
        <button className="text-button">
          Find<kbd>/</kbd>
        </button>
      </div>

      <h3>Icons</h3>
      <div className="ds-row">
        {ICON_NAMES.map((name) => (
          <IconButton key={name} name={name} label={name} />
        ))}
        <button className="text-button">
          <Icon name="plus" size={13} /> Add
        </button>
        <span className="bar-ai" data-ready title="Tutor ready">
          <span className="bar-ai-dot" />
        </span>
        <span className="bar-ai" title="No AI connected">
          <span className="bar-ai-dot" />
        </span>
      </div>

      <h3>Speak</h3>
      <div className="ds-row">
        <MicButton dictation={{ supported: true, listening: false, toggle: () => {}, stop: () => {} }} />
        <MicButton dictation={{ supported: true, listening: true, toggle: () => {}, stop: () => {} }} />
        <MicButton dictation={{ supported: false, listening: false, toggle: () => {}, stop: () => {} }} />
        <MicButton dictation={{ supported: true, listening: false, toggle: () => {}, stop: () => {} }} disabled />
      </div>
      <p className="ds-intro">Where the browser has no dictation: record, then Brain writes it down (the provider, or a local model fetched once).</p>
      <div className="ds-row">
        <MicButton dictation={{ supported: true, mode: 'record', phase: 'recording', listening: true, toggle: () => {} }} />
        <MicButton dictation={{ supported: true, mode: 'record', phase: 'transcribing', listening: false, toggle: () => {} }} />
        <MicButton dictation={{ supported: true, mode: 'record', phase: 'loading', progress: 0.34, listening: false, toggle: () => {} }} />
      </div>

      <h3>Level</h3>
      <p className="ds-intro">One mark for the four levels: a hill seen from above. New is an open point; each level adds ground.</p>
      <div className="ds-row">
        {[0, 1, 2, 3].map((l) => (
          <LevelMark key={l} level={l} size={28} />
        ))}
        {[0, 1, 2, 3].map((l) => (
          <LevelMark key={l} level={l} size={16} />
        ))}
      </div>
      <div className="ds-level">
        <LevelControl level={level} progress={{ done: 2, total: 5 }} onSet={setLevel} />
      </div>

      <h3>One moment</h3>
      <div className="ds-building">
        <Building drafting={{ provider: null, model: null, topics: 24, startedAt: STARTED, refining: false }} onStop={() => {}} />
      </div>

      <h3>Tuned by the tutor</h3>
      <ul className="tune-log">
        <TuneRow entry={{ id: 'a', at: '2026-11-28T10:00:00Z', kind: 'add', text: 'Give a worked example before the definition.', why: 'Asked for examples in three sessions.', state: 'applied' }} />
        <TuneRow entry={{ id: 'b', at: '2026-11-28T10:00:00Z', kind: 'add', text: 'Skip the check questions on review days.', why: 'Reviews ran long twice.', state: 'pending' }} />
        <TuneRow entry={{ id: 'c', at: '2026-11-20T10:00:00Z', kind: 'retire', text: 'Keep explanations under five lines.', why: 'Longer answers were rated better.', state: 'reverted' }} />
      </ul>

      <h3>A pinned exam</h3>
      <p className="ds-intro">In a course's card: renamed and dated in place, how ready it is, and Study for this exam. A second one has no topics yet.</p>
      <div className="ds-exam">
        <PinnedExam graph={EXAM_GRAPH} exam={{ id: 'ds-mid', title: 'Midterm 1', date: '2026-12-10', topicIds: ['a', 'b', 'c'], scope: 'weeks 1-6', result: null, hasCheatsheet: false }} onSaved={() => {}} write={async () => {}} />
        <PinnedExam graph={EXAM_GRAPH} exam={{ id: 'ds-final', title: 'Final', date: null, topicIds: [], scope: '', result: null, hasCheatsheet: false }} onSaved={() => {}} write={async () => {}} />
      </div>

      <h3>Usage so far</h3>
      <UsageSummary periods={USAGE_SAMPLE} />

      <h3>Tutor text and visuals</h3>
      <div className="ds-tutor msg-tutor">
        <RichText text={TUTOR_SAMPLE} />
      </div>
      <div className="ds-tutor">
        <RichText text={VISUAL_SAMPLES} />
        <RichText text={EXPLORER_SAMPLE} />
      </div>

      <h3>Rows and readouts</h3>
      <ol className="tdy-rows tdy-card ds-rows">
        {[
          ['UDP and TCP fundamentals', 'Networking', 'Basics to Solid', '5 h'],
          ['Convex sets and functions', 'Optimization', 'New to Basics', '2 h'],
        ].map(([title, where, step, time]) => (
          <li key={title} className="tdy-row">
            <button className="tdy-row-title">{title}</button>
            <span className="tdy-row-where">{where}</span>
            <span className="tdy-row-step">{step}</span>
            <span className="tdy-row-acts">
              <button className="text-button">Start</button>
              <button className="text-button">Know it</button>
              <button className="text-button">Skip</button>
            </span>
            <span className="mono tdy-row-time">{time}</span>
          </li>
        ))}
      </ol>
      <dl className="tdy-read ds-read">
        <div>
          <dt>Today</dt>
          <dd className="mono">
            24<small> / 30 min</small>
          </dd>
        </div>
        <div>
          <dt>Verified</dt>
          <dd className="mono">
            25<small> %</small>
          </dd>
        </div>
      </dl>

      <h3>Connect your AI</h3>
      <div className="ds-connect">
        <p className="bar-tools">
          <button className="text-button bar-ai">Tutor: Claude Code · Ready</button>
          <button className="text-button bar-ai" data-off>
            <span className="bar-ai-mark" aria-hidden="true" />
            No model connected
          </button>
        </p>
        <ConnectAi />
      </div>

      <h3>Map changes</h3>
      <div className="ds-changes">
        <ul className="changes">
          <li>
            <button className="change" aria-pressed="true">
              <span className="change-title">Business</span>
              <span className="change-note mono">new domain</span>
            </button>
          </li>
          <li>
            <button className="change" aria-pressed="true">
              <span className="change-title">Sales</span>
              <span className="change-note mono">new cluster · 3 topics</span>
            </button>
          </li>
          <li className="change-row" data-pointed>
            <button className="change" data-sub aria-pressed="true">
              <span className="change-title">Prospecting</span>
              <span className="change-note mono">Basics</span>
            </button>
            <span className="change-marks" role="group" aria-label="Mark Prospecting">
              <button className="mark-word" aria-pressed="false">Know it</button>
              <button className="mark-word" aria-pressed="false">New to me</button>
              <button className="mark-word" aria-pressed="false">Remove</button>
            </span>
          </li>
          <li className="change-row" data-mark="know">
            <button className="change" data-sub aria-pressed="true">
              <span className="change-title">Customer discovery</span>
              <span className="change-note mono">you know it · Solid</span>
            </button>
            <span className="change-marks">
              <button className="mark-word" aria-pressed="true">Know it</button>
            </span>
          </li>
          <li className="change-row" data-out>
            <button className="change" data-sub aria-pressed="false">
              <span className="change-title">Sales calls</span>
              <span className="change-note mono">left out</span>
            </button>
          </li>
        </ul>
        <ol className="refine-rounds" aria-label="Changes asked for">
          <li>
            <span className="refine-was mono">Add 3 topics, 1 new cluster, 1 new domain.</span>
            <span className="refine-ask">
              <span className="mono">You</span> fewer topics, I already know negotiation
            </span>
          </li>
          <li data-now>
            <span className="refine-was mono">Now: Add 2 topics, 1 new cluster, 1 new domain.</span>
          </li>
        </ol>
        <ul className="attachments">
          <li data-status="ready">
            <span className="attachment-name">syllabus.pdf</span>
            <span className="mono attachment-note">12 pages</span>
            <button className="text-button">Remove</button>
          </li>
          <li data-status="failed">
            <span className="attachment-name">scan.pdf</span>
            <span className="mono attachment-note">scan.pdf has no text layer (a scan?)</span>
            <button className="text-button">Remove</button>
          </li>
        </ul>
        <div className="draft-progress">
          <span className="draft-dot" aria-hidden="true" />
          <span>Drafting with sonnet…</span>
          <span className="mono">12 topics so far · 0:09</span>
          <button className="text-button">Stop</button>
        </div>
        <ol className="start-list">
          <li>
            <button className="start-item">
              <span className="start-rank mono">1</span>
              <span className="start-title">Customer discovery</span>
              <span className="start-where mono">Business / Sales · to Basics</span>
              <span className="start-why">Needed first for Prospecting · 1.5 h</span>
            </button>
          </li>
        </ol>
      </div>

      <h3>Attached in Learn</h3>
      <div className="ds-changes">
        <ul className="attachments composer-files">
          <li data-status="ready" data-kind="image">
            <img className="attachment-thumb" src={DS_IMAGE} alt="" />
            <span className="attachment-name">whiteboard.jpg</span>
            <span className="mono attachment-note">image</span>
            <button className="text-button">Remove</button>
          </li>
          <li data-status="ready">
            <span className="attachment-name">Pasted text (In open addressing…)</span>
            <span className="mono attachment-note">4k characters</span>
            <button className="text-button">Remove</button>
          </li>
          <li data-status="reading">
            <span className="attachment-name">lecture-7.pdf</span>
            <span className="mono attachment-note">reading…</span>
            <button className="text-button">Remove</button>
          </li>
        </ul>
        <div className="msg msg-user">
          <p className="msg-who mono">You</p>
          <p className="msg-user-text">Why does the load factor matter here?</p>
          <ul className="msg-files">
            <li className="msg-file-image">
              <img src={DS_IMAGE} alt="whiteboard.jpg" />
            </li>
            <li className="msg-file">
              <span className="attachment-name">lecture-7.pdf</span>
              <span className="mono attachment-note">18 pages</span>
            </li>
          </ul>
        </div>
      </div>

      <h3>Notes and their files</h3>
      <div className="ds-changes ds-static">
        <section className="learn-notes" aria-label="Notes example">
          <div className="learn-aside-h learn-notes-head">
            <h3 className="learn-notes-h">Notes</h3>
            <span className="learn-notes-acts">
              <UploadMenu label="Add a file or a link to this topic (or drop one here)" size={14} onFiles={() => {}} onLink={() => {}} />
              <MenuButton icon="download" size={14} label="Save the notes" items={[{ id: 'md', label: 'Markdown' }, { id: 'pdf', label: 'PDF' }]} onSelect={() => {}} />
              <IconButton name="expand" size={14} label="Widen the panel" />
            </span>
          </div>
          <RichText text={NOTE_SAMPLE} className="learn-note" />
          <FileList files={DS_FILES} uploads={[{ key: 1, name: 'lecture-7.pdf', progress: 0.42 }, { key: 2, name: 'slides.key', progress: 0, error: 'Brain keeps PDFs, pictures, text and Markdown, and Word (.docx).' }]} onOpen={() => {}} onRemove={() => {}} onDismiss={() => {}} />
        </section>
        <ul className="menu" role="menu" aria-label="Upload example">
          {['PDF', 'Image or photo', 'Text or Markdown', 'Word (.docx)', 'Link'].map((label) => (
            <li key={label} role="none">
              <button className="menu-item" role="menuitem">
                {label}
              </button>
            </li>
          ))}
        </ul>
        <form className="upload-link" aria-label="Link example" onSubmit={(e) => e.preventDefault()}>
          <input type="url" placeholder="https://…" aria-label="Link address" defaultValue="https://en.wikipedia.org/wiki/Hash_table" />
          <button type="submit" className="text-button">
            Add
          </button>
          <button type="button" className="text-button">
            Cancel
          </button>
        </form>
        <div className="file-read file-read-plain">
          <p>Open addressing keeps every entry in the table itself. A probe sequence decides where to look next when a slot is taken.</p>
        </div>
      </div>

      <h3>Cheat sheet</h3>
      <div className="ds-changes ds-static">
        <SheetSetup examId={`ds-${name}`} preview={{ has: true, options: { instructions: 'Focus on proofs', pages: 2 } }} onWrite={() => {}} onOpen={() => {}} onClose={() => {}} />
      </div>

      <h3>Topics from chat</h3>
      <div className="ds-changes">
        <div className="msg msg-tutor">
          <p className="msg-offmap">
            <span className="msg-offmap-note mono">Not on your map</span>
            <span className="msg-offmap-names">Bloom filters · Count-min sketch</span>
            <button className="text-button">Add to map</button>
          </p>
        </div>
      </div>

      <h3>Marks</h3>
      <div className="ds-row ds-marks">
        <span>
          <i className="mapkey-open" /> Unexplored
        </span>
        <span>
          <i className="mapkey-next" /> Next step
        </span>
        <span>
          <i className="mapkey-route" /> Route
        </span>
        <span className="map-controls ds-inline">
          <span className="map-scope">Networking</span>
          <span className="zoomer" role="group" aria-label="Zoom">
            <IconButton name="plus" label="Zoom in" />
            <IconButton name="minus" label="Zoom out" />
            <IconButton name="fit" label="Whole map" className="zoomer-fit" />
          </span>
        </span>
        <button className="switch" role="switch" aria-checked={used} aria-label="Use" onClick={() => setUsed(!used)}>
          <span />
        </button>
        <span className="ds-toast">
          Virtual memory and paging: Basics to Solid <b>Undo</b>
        </span>
      </div>
      {/* S-230, S-231: a tutor's page in a reply, and one material for extra learning. */}
      <PageCard page={{ id: 'design-example', title: 'Fourier series by hand' }} />
      <ul className="materials-list">
        <li className="material">
          <a className="material-title" href="#design">
            Lecture 3: elimination with matrices
          </a>
          <p className="material-meta mono">
            MIT OpenCourseWare · lecture notes · 50 min<span className="material-paid">Paid</span>
          </p>
          <p className="material-why">Builds on the basics you have, towards Solid.</p>
          <div className="material-verdicts">
            <button className="material-verdict" aria-pressed>
              Done
            </button>
            <button className="material-verdict">Useful</button>
            <button className="material-verdict">Not useful</button>
          </div>
        </li>
      </ul>
    </section>
  );
}

/**
 * The living style guide (docs/DESIGN.md §9): the tokens and components every
 * screen is built from, in every palette and both modes, side by side.
 */
/** A topic's note and files, for the Notes example. */
const NOTE_SAMPLE = '## Basics\n\n- A hash maps a key to a slot: $h(k) \\bmod m$\n- **Load factor** $\\alpha = n / m$; keep it under about 0.7';
const DS_FILES: TopicFile[] = [
  { id: 'a', topicId: 'x', name: 'Lecture 3 – hashing.pdf', kind: 'pdf', mime: 'application/pdf', size: 1_400_000, chars: 18_000, pages: 12, addedAt: '2026-11-28T10:00:00Z' },
  { id: 'b', topicId: 'x', name: 'whiteboard.jpg', kind: 'image', mime: 'image/jpeg', size: 380_000, chars: 0, addedAt: '2026-11-28T10:00:00Z' },
  { id: 'c', topicId: 'x', name: 'Hash table – Wikipedia', kind: 'link', mime: 'text/uri-list', size: 0, chars: 41_000, url: 'https://en.wikipedia.org/wiki/Hash_table', addedAt: '2026-11-28T10:00:00Z' },
];

/** A stand-in photo for the attachment examples: a few strokes on a board. */
const DS_IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="140"><rect width="220" height="140" fill="#e9e6df"/><g fill="none" stroke="#2b2a27" stroke-width="2"><rect x="20" y="30" width="30" height="24"/><rect x="50" y="30" width="30" height="24"/><rect x="80" y="30" width="30" height="24"/><rect x="110" y="30" width="30" height="24"/><path d="M65 70 q20 30 60 10"/></g><text x="20" y="110" font-family="sans-serif" font-size="14" fill="#2b2a27">h(k) mod 4</text></svg>')}`;

const ALL_SCENES = THEMES.map((t) => t.scene.id);

/** The theme picker with its own state, so trying it here does not change the app's theme. */
function PickerSample({ start, animated: startAnimated, all }: { start: ThemeId; animated: boolean; all?: boolean }) {
  const [chosen, setChosen] = useState({ id: start, animated: startAnimated });
  const [motion, setMotion] = useState<MotionLevel>('high');
  return <ThemePicker value={chosen.id} animated={chosen.animated} motion={motion} onPick={(id, animated) => setChosen({ id, animated })} onMotion={setMotion} scenes={all ? ALL_SCENES : undefined} />;
}

export function DesignScreen() {
  const current = useApp((s) => themeOf(s.theme, s.palette).id);
  return (
    <main className="ds">
      <h1 className="settings-title">Design</h1>
      <p className="ds-intro">Every screen is built from these tokens and components. New UI uses them, and nothing else.</p>
      <div className="ds-grid">
        {SHEETS.map((sheet) => (
          <Sheet key={sheet.name} {...sheet} />
        ))}
      </div>
      <h2 className="ds-section">Theme picker</h2>
      <p className="ds-intro">Settings → Theme. Each sheet is drawn in its own theme's colours; an animated twin is offered once its scene is built, and then Calm or Lively.</p>
      <div className="ds-grid ds-themes">
        {SHEETS.slice(0, 2).map((sheet) => (
          <section key={sheet.name} className="ds-sheet" data-palette={sheet.palette} data-theme={sheet.theme}>
            <h2 className="ds-name">{sheet.name}</h2>
            <h3>As Settings shows it today</h3>
            <PickerSample start={current} animated={false} />
            <h3>Every scene built, an animated one chosen</h3>
            <PickerSample start="lime" animated all />
          </section>
        ))}
      </div>
      <h2 className="ds-section">Visuals</h2>
      <p className="ds-intro">Every kind the tutor can draw, with its controls and the verdict line under it, in both modes.</p>
      <div className="ds-grid ds-visuals">
        {SHEETS.slice(0, 2).map((sheet) => (
          <section key={sheet.name} className="ds-sheet" data-palette={sheet.palette} data-theme={sheet.theme}>
            <h2 className="ds-name">{sheet.name}</h2>
            {Object.entries(SPECS).map(([name, raw]) => {
              const parsed = parseVisual(JSON.stringify(raw));
              if (!parsed.ok) return <p key={name}>{parsed.error}</p>;
              const spec: VisualSpec = parsed.spec;
              return (
                <div key={name} className="ds-visual">
                  <h3>{VISUAL_LABELS[spec.kind]}</h3>
                  <VisualFrame spec={spec} foot={<VisualVerdict kind={spec.kind} demo />} />
                </div>
              );
            })}
            {SKETCHES.map(([name, raw]) => {
              const parsed = parseVisual(JSON.stringify(raw));
              if (!parsed.ok) return <p key={name}>{parsed.error}</p>;
              return (
                <div key={name} className="ds-visual">
                  <h3>{name}</h3>
                  <VisualFrame spec={parsed.spec} />
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </main>
  );
}
