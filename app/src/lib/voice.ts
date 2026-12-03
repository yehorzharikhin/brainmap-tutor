import { keyOf } from './keys';
import { useSettings } from './settings';
import { useApp } from './store';

/**
 * The voice key (S-209), by default V: wherever there is a text field with a
 * mic, it starts dictation into it; pressed again it stops (or, as a setting,
 * it is held while speaking). In a text field the key types its letter, so
 * there it works with Alt. With no field on the screen it opens Learn's
 * "What do you want to learn?" and listens there.
 */
function micHere(): HTMLButtonElement | null {
  const visible = [...document.querySelectorAll<HTMLButtonElement>('button.mic:not(:disabled)')].filter((b) => b.offsetParent !== null);
  if (visible.length === 0) return null;
  // The one already listening; else the one beside where the learner is typing; else an open dialog's; else the screen's.
  const on = visible.find((b) => b.dataset.on !== undefined);
  const near = document.activeElement?.closest('form, [role="dialog"], .sourcebox, .composer')?.querySelector<HTMLButtonElement>('button.mic:not(:disabled)');
  const dialogs = [...document.querySelectorAll('[role="dialog"]')];
  const inDialog = visible.find((b) => dialogs.some((d) => d.contains(b)));
  return on ?? (near && visible.includes(near) ? near : null) ?? inDialog ?? visible[0]!;
}

const listening = (mic: HTMLButtonElement | null) => mic?.dataset.on !== undefined;

function start(): void {
  const mic = micHere();
  if (mic) {
    if (!listening(mic)) mic.click();
    return;
  }
  // No text field here: say what you want to learn.
  const app = useApp.getState();
  app.select(null);
  app.navigate('learn');
  let tries = 0;
  const wait = window.setInterval(() => {
    const found = micHere();
    if (found || ++tries > 30) window.clearInterval(wait);
    if (found && !listening(found)) found.click();
  }, 60);
}

function stop(): void {
  const mic = micHere();
  if (listening(mic)) mic!.click();
}

/** Whether a key event is the voice key: the key itself outside a text field, with Alt inside one (or anywhere). */
function isVoiceKey(event: KeyboardEvent, typing: boolean): boolean {
  if (event.metaKey || event.ctrlKey) return false;
  const key = keyOf('voice', useSettings.getState().keys);
  // With Alt some keyboards give another character, so the physical key is compared too.
  const same = event.key.toLowerCase() === key || (key.length === 1 && event.code === `Key${key.toUpperCase()}`);
  return same && (event.altKey || !typing);
}

/** Wire the voice key to the window; returns the cleanup. `isTyping` says whether a target is a text field. */
export function listenForVoiceKey(isTyping: (target: EventTarget | null) => boolean): () => void {
  let held = false;
  const down = (event: KeyboardEvent) => {
    if (!isVoiceKey(event, isTyping(event.target)) || useApp.getState().sample) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (useSettings.getState().voiceHold) {
      held = true;
      start();
    } else if (listening(micHere())) stop();
    else start();
  };
  const up = (event: KeyboardEvent) => {
    if (!held) return;
    const key = keyOf('voice', useSettings.getState().keys);
    if (event.key.toLowerCase() === key || event.code === `Key${key.toUpperCase()}` || event.key === 'Alt') {
      held = false;
      stop();
    }
  };
  // Capture: before the screens' own key handlers, so the key never also acts as something else.
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  return () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
  };
}
