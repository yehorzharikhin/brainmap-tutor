/**
 * ADR 0029: when things appear in an animated scene. The owner's rule: never a distraction, never mechanical, and
 * Lively not empty: at Lively a main fly-by about once a minute (on screen about a fifth to a quarter of the time),
 * small agents visiting about half the time; at Calm a fly-by now and then, nothing small. Every number of it
 * lives here, in scene seconds (the scene clock runs only while the scene is live: visible, focused, on screen).
 * Pure: no DOM, no clock of its own.
 */

export type Motion = 'low' | 'high';
export type Range = readonly [number, number];

/** Start to start, drawn at random each time. */
export const FLYBY: Record<Motion, { first: Range; every: Range }> = {
  /** Lively: the first 15-30 s after the map opens, then one every 45-80 s. */
  high: { first: [15, 30], every: [45, 80] },
  /** Calm: one every 12-20 minutes (the first too). */
  low: { first: [720, 1200], every: [720, 1200] },
};

/**
 * Start to start, never less than this many times the fly-by's own length (its walk and its linger), drawn at random
 * each time: a long one (Sea's boat, 45 s) is followed by a longer quiet, so the screen is empty most of the time.
 */
export const FLYBY_SPACE: Range = [3, 4];

/** After a level change the next fly-by is planned again from the last one, but never sooner than this. */
export const FLYBY_SETTLE = 20;

/**
 * Small agents (Lively only) come in visits: a quiet rest with none, then a visit during which each kind starts on
 * its own `every` and `max`; when the visit ends no new one starts and the live ones finish their walk.
 */
export const VISITS = { first: [20, 45] as Range, rest: [25, 50] as Range, length: [25, 50] as Range };

/** A level change eases over this many seconds (smoothstep), so nothing moves in a step. */
export const LEVEL_EASE = 1;

/** Fades of an agent: in at birth, out when its level no longer allows it. */
export const AGENT_FADE = 1;

const pick = (range: Range, rand: () => number) => range[0] + (range[1] - range[0]) * rand();

/** When the next main fly-by is due. One at a time: a fly-by due while another is alive waits for it. */
export class FlybySchedule {
  /** Scene seconds when the next one is due. */
  next: number;
  /** When the last one started (null: none yet), and its length (its walk and its linger, seconds). */
  private last: number | null = null;
  private length = 0;

  constructor(
    private motion: Motion,
    private rand: () => number = Math.random,
    private opened = 0,
  ) {
    this.next = opened + pick(FLYBY[motion].first, rand);
  }

  /** It is time and none is alive. */
  due(now: number, alive: boolean): boolean {
    return !alive && now >= this.next;
  }

  /** One `length` seconds long started now (on schedule, or called): the next is planned from it. */
  started(now: number, length = 0): void {
    this.last = now;
    this.length = length;
    this.next = now + this.gap(FLYBY[this.motion].every);
  }

  /** Start to start: drawn from `range`, and never less than `FLYBY_SPACE` times the last one's length. */
  private gap(range: Range): number {
    const every = pick(range, this.rand);
    return this.length > 0 ? Math.max(every, this.length * pick(FLYBY_SPACE, this.rand)) : every;
  }

  /** The level changed: planned again from the last fly-by (or the opening) at the new level's pace. */
  setMotion(now: number, motion: Motion): void {
    if (motion === this.motion) return;
    this.motion = motion;
    const anchor = this.last ?? this.opened;
    const gap = this.last === null ? pick(FLYBY[motion].first, this.rand) : this.gap(FLYBY[motion].every);
    this.next = Math.max(now + FLYBY_SETTLE, anchor + gap);
  }
}

/** Whether small agents may start now: only at Lively, and only inside a visit. */
export class VisitSchedule {
  private from: number;
  private until: number;

  constructor(
    private rand: () => number = Math.random,
    now = 0,
  ) {
    this.from = now + pick(VISITS.first, rand);
    this.until = this.from + pick(VISITS.length, rand);
  }

  /** Inside a visit at this moment (advances to the next visit once one is over). */
  open(now: number, motion: Motion): boolean {
    if (now >= this.until) {
      this.from = Math.max(now, this.until) + pick(VISITS.rest, this.rand);
      this.until = this.from + pick(VISITS.length, this.rand);
    }
    return motion === 'high' && now >= this.from && now < this.until;
  }

  /** When the current or next visit starts and ends (for tests and the test hook). */
  get window(): [number, number] {
    return [this.from, this.until];
  }
}

/** One eased level, 0 Calm .. 1 Lively: a linear value that follows its target at 1/`LEVEL_EASE` per second, smoothstepped. */
export class Level {
  private lin: number;
  constructor(motion: Motion) {
    this.lin = motion === 'high' ? 1 : 0;
  }

  /** Steps towards the target; returns whether the eased value changed. */
  step(dt: number, motion: Motion): boolean {
    const target = motion === 'high' ? 1 : 0;
    const before = this.lin;
    const room = dt / LEVEL_EASE;
    this.lin = before + Math.max(-room, Math.min(room, target - before));
    return this.lin !== before;
  }

  /** 0..1, eased. */
  get value(): number {
    const x = this.lin;
    return x * x * (3 - 2 * x);
  }
}

/** A per-level setting: a number, or { low, high } blended by the eased level. */
export const perLevel = (v: number | { low: number; high: number } | undefined, level: number): number | undefined =>
  v !== undefined && typeof v === 'object' ? v.low + (v.high - v.low) * level : v;
