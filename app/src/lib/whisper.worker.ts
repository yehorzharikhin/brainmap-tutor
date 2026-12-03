/// <reference lib="webworker" />
/**
 * Local speech to text (S-62): a small multilingual Whisper model run in the
 * browser, for browsers without built-in dictation. The model is fetched once
 * from the Hugging Face hub (public files, nothing is sent) and kept in the
 * browser's cache; the runtime itself is served by Brain, never a CDN.
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';

export const WHISPER_MODEL = 'onnx-community/whisper-base';

export type WorkerIn = { id: number; audio: Float32Array };
export type WorkerOut =
  | { id: number; type: 'loading'; progress: number }
  | { id: number; type: 'working' }
  | { id: number; type: 'done'; text: string }
  | { id: number; type: 'error'; message: string };

env.allowLocalModels = false;
env.useBrowserCache = true;
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
if (onnx.wasm) {
  onnx.wasm.wasmPaths = { wasm: new URL(wasm, self.location.href).href, mjs: new URL(mjs, self.location.href).href };
  // Threads need cross-origin isolation, which a local page does not have.
  if (!self.crossOriginIsolated) onnx.wasm.numThreads = 1;
}

let model: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
const files = new Map<string, { loaded: number; total: number }>();

function load(id: number) {
  model ??= pipeline('automatic-speech-recognition', WHISPER_MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== 'progress' || !p.file || !p.total) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      post({ id, type: 'loading', progress: total ? loaded / total : 0 });
    },
  }) as Promise<AutomaticSpeechRecognitionPipeline>;
  model.catch(() => (model = null));
  return model;
}

const post = (message: WorkerOut) => (self as unknown as Worker).postMessage(message);

self.onmessage = async (event: MessageEvent<WorkerIn>) => {
  const { id, audio } = event.data;
  try {
    const asr = await load(id);
    post({ id, type: 'working' });
    const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5, task: 'transcribe' });
    const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text).trim();
    post({ id, type: 'done', text });
  } catch (error) {
    post({ id, type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
