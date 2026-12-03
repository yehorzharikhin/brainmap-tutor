/**
 * Keyboard shortcuts (S-121): one list of what can be done from the keyboard,
 * each with a default key the learner may change in Settings → Advanced.
 * Overrides are kept with the learner (`settings.keys`: action → key).
 */
export const SHORTCUTS = [
  { id: 'find', label: 'Find a topic', key: '/' },
  { id: 'today', label: 'Go to Today', key: 't' },
  { id: 'map', label: 'Go to the Map', key: 'g' },
  { id: 'learn', label: 'Go to Learn', key: 'l' },
  { id: 'settings', label: 'Go to Settings', key: 's' },
  { id: 'add', label: 'Add', key: 'a' },
  { id: 'voice', label: 'Speak instead of typing', key: 'v' },
  { id: 'newTopic', label: 'New topic by hand', key: 'n' },
  { id: 'rate', label: 'Rate the open topic’s cluster', key: 'k' },
  { id: 'entry', label: 'Open the full entry of the open topic', key: 'enter' },
] as const;

export type ShortcutId = (typeof SHORTCUTS)[number]['id'];

/** Keys with a fixed meaning that no action may take. */
export const FIXED_KEYS: Array<{ keys: string; label: string }> = [
  { keys: '0 1 2 3', label: 'Set the open topic’s level' },
  { keys: 'Esc', label: 'Close, or step back' },
  { keys: 'Ctrl K', label: 'Find a topic, from anywhere' },
];
const RESERVED = new Set(['0', '1', '2', '3', 'escape', 'tab', ' ', 'shift', 'control', 'alt', 'meta']);

export const keyOf = (id: ShortcutId, overrides: Record<string, string>): string => overrides[id] ?? SHORTCUTS.find((s) => s.id === id)!.key;

/** The action a pressed key stands for, with the learner's changes applied. */
export function actionFor(key: string, overrides: Record<string, string>): ShortcutId | null {
  const pressed = key.toLowerCase();
  return SHORTCUTS.find((s) => keyOf(s.id, overrides) === pressed)?.id ?? null;
}

/** Why a key cannot be given to an action, or null when it can. */
export function keyProblem(id: ShortcutId, key: string, overrides: Record<string, string>): string | null {
  const pressed = key.toLowerCase();
  if (RESERVED.has(pressed) || pressed.length > 12) return 'That key is taken by Brain itself.';
  const other = SHORTCUTS.find((s) => s.id !== id && keyOf(s.id, overrides) === pressed);
  return other ? `Already used for “${other.label}”.` : null;
}

/** How a key reads on screen. */
export const keyName = (key: string) => (key === 'enter' ? 'Enter' : key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1));
