/** S-228: the right panel's width: dragged at its left edge, remembered; it may cover the chat. */
export const ASIDE_MIN = 260;
const ASIDE_DEFAULT = 320;
const THREADS_W = 320;
/** The chat keeps at least this much beside the panel; past it the panel lies over the chat. */
const CHAT_MIN = 440;
const WIDTH_KEY = 'brain.learn.rightWidth';
export const savedWidth = () => {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= ASIDE_MIN ? n : ASIDE_DEFAULT;
  } catch {
    return ASIDE_DEFAULT;
  }
};
export const keepWidth = (n: number) => {
  try {
    localStorage.setItem(WIDTH_KEY, String(Math.round(n)));
  } catch {
    // Not persisted in private mode.
  }
};

/** Where the panel stands for a given screen: its width, the column it keeps in the grid, and whether it lies over the chat. */
export function asideLayout(want: number, viewport: number, threadsOpen: boolean) {
  const max = Math.max(ASIDE_MIN, viewport - 56);
  const width = Math.round(Math.min(Math.max(want, ASIDE_MIN), max));
  const room = viewport - (threadsOpen ? THREADS_W : 0) - CHAT_MIN;
  const column = room >= ASIDE_MIN ? Math.min(width, room) : 0;
  return { width, column, over: width > column, max };
}
