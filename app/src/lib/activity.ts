import { useEffect, useRef } from 'react';
import { create } from 'zustand';

/** How long after the last input the learner still counts as there (S-66). */
export const IDLE_MS = 2 * 60_000;
/** How often the app reports in while a session is open on the Learn screen. */
export const TICK_MS = 15_000;

interface ActivityState {
  sessionId: string | null;
  /** Active time the server has counted, as of `syncedAt`. */
  activeMs: number;
  syncedAt: number;
  active: boolean;
}

/** The active time of the session shown on the Learn screen, for the clock in the bar. */
export const useActivity = create<ActivityState>(() => ({ sessionId: null, activeMs: 0, syncedAt: 0, active: false }));

async function report(sessionId: string, active: boolean) {
  try {
    const res = await fetch('/api/sessions/activity', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, active }) });
    const data = (await res.json()) as { open?: boolean; activeMs?: number };
    if (data.open === false) return useActivity.setState({ sessionId: null, active: false });
    useActivity.setState({ sessionId, activeMs: data.activeMs ?? 0, syncedAt: Date.now(), active });
  } catch {
    /* the next tick tries again */
  }
}

/**
 * While a session is open on the Learn screen: report every few seconds
 * whether the learner is there (tab visible, and input in the last two
 * minutes or the tutor answering). Only that time counts as session time.
 */
export function useActivityTracker(sessionId: string | null | undefined, streaming: boolean) {
  const answering = useRef(streaming);
  answering.current = streaming;
  useEffect(() => {
    if (!sessionId) return;
    let lastInput = Date.now();
    const isActive = () => document.visibilityState === 'visible' && (answering.current || Date.now() - lastInput < IDLE_MS);
    const onInput = () => {
      const wasIdle = Date.now() - lastInput >= IDLE_MS;
      lastInput = Date.now();
      if (wasIdle) void report(sessionId, true);
    };
    const onVisibility = () => void report(sessionId, isActive());
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll'] as const;
    for (const e of events) window.addEventListener(e, onInput, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    void report(sessionId, isActive());
    const timer = setInterval(() => void report(sessionId, isActive()), TICK_MS);
    return () => {
      clearInterval(timer);
      for (const e of events) window.removeEventListener(e, onInput, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      void report(sessionId, false);
    };
  }, [sessionId]);
}
