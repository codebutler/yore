// MacinTalk 3 voice engine — the REAL classic-Mac novelty voices (Zarvox,
// Trinoids, Cellos, Pipe Organ, …, PlainTalk 1.2, Apple/SoftVoice 1994),
// spoken by the original 68k synthesizer running under a Musashi CPU
// emulator compiled to wasm (vendor/macintalk/ — our harness, see its
// SOURCE.md; the synthesizer resources + 19 voice files ride along under
// vendor/macintalk/res + /voices). Bit-exact output, fully offline once the
// ~1.3MB of wasm+resources lazy-loads on first selection.
//
// Synthesis runs in a module Worker (macintalk-worker.js): the emulator
// spends ~0.5s of compute per second of audio, which would visibly freeze
// the desktop if run on the main thread. This module is just the async
// client — post {voice, text}, await Float32 PCM (transferred back).

import { stripMarkup } from "./text.ts";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map() as Map<number, { resolve: Function; reject: Function }>;
let opts: { voice?: string } = {};

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL("./macintalk-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const { id, pcm, rate, error } = e.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(error));
      else p.resolve({ pcm: new Float32Array(pcm), sampleRate: rate });
    };
    worker.onerror = (e) => {
      // A dead worker fails everything in flight; drop it so the next
      // render spawns a fresh one.
      for (const p of pending.values()) p.reject(new Error(e.message || "worker error"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

function request(voice: string, text: string): Promise<{ pcm: Float32Array; sampleRate: number }> {
  const id = nextId++;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, voice, text });
  });
}

export default {
  id: "macintalk",
  label: "MacinTalk 3",
  configure(cfg: Readonly<Record<string, string | number | undefined>>) {
    opts = typeof cfg.voice === "string" ? { voice: cfg.voice } : {};
  },
  // Warm the worker + wasm on selection (first message triggers the load;
  // an empty text renders nothing but forces boot).
  async load() {
    getWorker();
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: string): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    try {
      return await request(opts.voice || "fred", clean);
    } catch (e) {
      console.warn("[butler] MacinTalk render failed", e);
      return null;
    }
  },
};
