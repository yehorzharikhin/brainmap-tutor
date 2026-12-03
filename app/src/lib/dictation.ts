import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkerIn, WorkerOut } from './whisper.worker';

/**
 * Dictation in every browser (S-62). Where the browser has speech recognition
 * (Chrome, Edge, Safari) words appear as they are said. Everywhere else, and
 * when the browser's own fails, Brain records the audio and writes it down
 * when you stop: through the connected provider when it has speech to text,
 * otherwise with a small Whisper model run locally in the browser (about
 * 80 MB, fetched once and cached).
 */
type Recognition = {
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>; resultIndex: number }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
};

const SpeechAPI =
  (globalThis as unknown as { SpeechRecognition?: new () => Recognition }).SpeechRecognition ??
  (globalThis as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

const canRecord = typeof MediaRecorder !== 'undefined' && Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);

export type DictationMode = 'speech' | 'record' | 'none';
const MODE_KEY = 'brain.dictation';
export const MODEL_MB = 80;

/** Which way this browser dictates. `brain.dictation = record` forces recording (tests, or a broken built-in). */
export function dictationMode(): DictationMode {
  let forced: string | null = null;
  try {
    forced = localStorage.getItem(MODE_KEY);
  } catch {
    /* private mode */
  }
  if (forced === 'record' && canRecord) return 'record';
  if (SpeechAPI) return 'speech';
  return canRecord ? 'record' : 'none';
}

function rememberRecord() {
  try {
    localStorage.setItem(MODE_KEY, 'record');
  } catch {
    /* private mode */
  }
}

export type DictationPhase = 'idle' | 'listening' | 'recording' | 'loading' | 'transcribing';

// ----- audio: recording → 16 kHz mono samples → WAV -----

const RATE = 16_000;

async function toSamples(blob: Blob): Promise<Float32Array> {
  const Ctx = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx({ sampleRate: RATE });
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const out = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < data.length; i++) out[i]! += data[i]! / audio.numberOfChannels;
    }
    return out;
  } finally {
    void ctx.close();
  }
}

export function encodeWav(samples: Float32Array, rate = RATE): Uint8Array {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i]!)) * 0x7fff, true);
  return new Uint8Array(view.buffer);
}

// ----- transcription: the provider first, then the local model -----

let providerOff = 0; // until when the provider is known to have no speech to text

async function viaProvider(samples: Float32Array): Promise<string | null> {
  if (Date.now() < providerOff) return null;
  try {
    const res = await fetch('/api/ai/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: encodeWav(samples) as BodyInit });
    const text = res.ok ? ((await res.json()) as { text: string | null }).text : null;
    if (text !== null) return text;
  } catch {
    /* offline: try locally */
  }
  providerOff = Date.now() + 5 * 60_000;
  return null;
}

let worker: Worker | null = null;
let nextId = 1;

function viaLocal(samples: Float32Array, onPhase: (phase: DictationPhase, progress?: number) => void): Promise<string> {
  worker ??= new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
  const id = nextId++;
  const w = worker;
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent<WorkerOut>) => {
      const m = event.data;
      if (m.id !== id) return;
      if (m.type === 'loading') onPhase('loading', m.progress);
      else if (m.type === 'working') onPhase('transcribing');
      else {
        w.removeEventListener('message', onMessage);
        if (m.type === 'done') resolve(m.text);
        else reject(new Error(m.message));
      }
    };
    w.addEventListener('message', onMessage);
    w.postMessage({ id, audio: samples } satisfies WorkerIn, [samples.buffer]);
  });
}

/** Tests replace the transcriber (no model download in a browser test). */
type Transcriber = (samples: Float32Array, onPhase: (phase: DictationPhase, progress?: number) => void) => Promise<string>;
const testTranscriber = () => (globalThis as unknown as { __brainTranscribe?: Transcriber }).__brainTranscribe;

async function transcribe(samples: Float32Array, onPhase: (phase: DictationPhase, progress?: number) => void): Promise<string> {
  const test = testTranscriber();
  if (test) return test(samples, onPhase);
  onPhase('transcribing');
  return (await viaProvider(samples)) ?? viaLocal(samples, onPhase);
}

/**
 * Dictation into a text field: what is said is appended to what was there
 * when it started. `toggle` starts or stops; `settle` stops and resolves with
 * the field's final text once any recording is written down (call it before
 * sending).
 */
export function useDictation(text: string, setText: (text: string) => void) {
  const [mode, setMode] = useState<DictationMode>(dictationMode);
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const pending = useRef<Promise<string> | null>(null);
  const base = useRef('');
  const latest = useRef(text);
  latest.current = text;

  useEffect(
    () => () => {
      recognition.current?.stop();
      if (recorder.current?.state === 'recording') recorder.current.stop();
    },
    [],
  );

  const append = useCallback(
    (said: string) => {
      const value = said.trim() ? `${latest.current ? `${latest.current.trimEnd()} ` : ''}${said.trim()}` : latest.current;
      latest.current = value;
      setText(value);
      return value;
    },
    [setText],
  );

  const startRecording = useCallback(async () => {
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('The microphone is blocked. Allow it for this page in the browser, then try again.');
      return;
    }
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream);
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    pending.current = new Promise<string>((resolve) => {
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        try {
          const samples = await toSamples(new Blob(chunks, { type: r.mimeType }));
          if (samples.length < RATE / 4) return resolve(latest.current);
          const said = await transcribe(samples, (p, value) => {
            setPhase(p);
            if (value !== undefined) setProgress(value);
          });
          resolve(append(said));
        } catch {
          setError('That could not be written down. Try again, or type it.');
          resolve(latest.current);
        } finally {
          setPhase('idle');
          pending.current = null;
        }
      };
    });
    recorder.current = r;
    r.start();
    setPhase('recording');
  }, [append]);

  const startSpeech = useCallback(() => {
    if (!SpeechAPI) return;
    const r = new SpeechAPI();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    base.current = latest.current ? `${latest.current.trimEnd()} ` : '';
    r.onresult = (e) => {
      let said = '';
      for (let i = 0; i < e.results.length; i++) said += e.results[i]![0]!.transcript;
      latest.current = base.current + said;
      setText(latest.current);
    };
    r.onend = () => {
      setPhase('idle');
      recognition.current = null;
    };
    r.onerror = (e) => {
      setPhase('idle');
      // Some browsers expose the API but cannot reach their speech service (Brave, Chromium builds).
      if (e.error === 'network' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        if (canRecord) {
          rememberRecord();
          setMode('record');
          setError("This browser's dictation is not working, so Brain will write it down itself. Press Speak again.");
        }
      } else if (e.error === 'not-allowed') setError('The microphone is blocked. Allow it for this page in the browser, then try again.');
    };
    recognition.current = r;
    r.start();
    setError(null);
    setPhase('listening');
  }, [setText]);

  const stop = useCallback(() => {
    recognition.current?.stop();
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  const toggle = useCallback(() => {
    if (phase === 'listening' || phase === 'recording') return stop();
    if (phase !== 'idle') return;
    if (mode === 'speech') startSpeech();
    else if (mode === 'record') void startRecording();
  }, [mode, phase, startRecording, startSpeech, stop]);

  const settle = useCallback(async (): Promise<string> => {
    stop();
    return pending.current ? pending.current : latest.current;
  }, [stop]);

  return {
    supported: mode !== 'none',
    mode,
    phase,
    progress,
    error,
    listening: phase === 'listening' || phase === 'recording',
    /** Recording is being written down: the field is not final yet. */
    busy: phase === 'loading' || phase === 'transcribing',
    toggle,
    stop,
    settle,
  };
}

export type Dictation = ReturnType<typeof useDictation>;
