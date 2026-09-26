// DECtalk voice engine — the classic '90s Klatt synth ("Perfect Paul",
// the Stephen Hawking voice), via @dectalk/dectalk's single-threaded
// WebAssembly build (vendor/dectalk). No worker / no SharedArrayBuffer, so
// it runs on a plain static host; the ~1MB wasm loads once and it's then
// fully offline. Renders raw Int16 PCM at 11025 Hz.

import { stripMarkup } from "./text.ts";

const SAMPLE_RATE = 11025;
const FORMAT_11KHZ = 0x0001;

// Structural shape of the DECtalk emscripten module — vendor/dectalk/dectalk.mjs
// is @ts-nocheck, so this is the seam that gives its surface real types here.
interface DectalkModule {
  _tts_init(): number;
  _tts_reset(): void;
  _tts_speak(ptr: number, format: number): number;
  _tts_get_buffer(): number;
  _tts_get_buffer_length(): number;
  _malloc(size: number): number;
  _free(ptr: number): void;
  HEAP16: { buffer: ArrayBufferLike };
}

let modulePromise: Promise<DectalkModule> | null = null;

function loadModule(): Promise<DectalkModule> {
  if (!modulePromise) {
    modulePromise = (async (): Promise<DectalkModule> => {
      const { ModuleFactory } = await import("../../../../../vendor/dectalk/dectalk.mjs");
      const wasmUrl = new URL("../../../../../vendor/dectalk/DECtalkMini.wasm", import.meta.url)
        .href;
      const m = await new Promise<DectalkModule>((resolve) => {
        ModuleFactory({
          locateFile: (p: string) => (p.endsWith(".wasm") ? wasmUrl : p),
          onRuntimeInitialized(this: DectalkModule) {
            resolve(this);
          },
        });
      });
      if (m._tts_init() !== 0) throw new Error("DECtalk init failed");
      return m;
    })();
  }
  return modulePromise;
}

export default {
  id: "dectalk",
  label: "DECtalk — '90s (Paul)",
  async load() {
    await loadModule();
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: string): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    let m;
    try {
      m = await loadModule();
    } catch (e) {
      console.warn("[butler] DECtalk load failed", e);
      return null;
    }
    try {
      m._tts_reset();
      // _tts_speak takes a UTF-8 *pointer*, not a JS string. Passing the
      // string straight in coerces it to a bogus address, so DECtalk just
      // re-speaks the same fixed garbage every time (the "emsci" bug — and
      // the upstream node wrapper has it too). Marshal into the heap by
      // hand: the build doesn't export stringToUTF8/HEAPU8, but _malloc and
      // HEAP16.buffer are reachable, so write the bytes through our own
      // view (taken after _malloc, which may have grown memory).
      const bytes = new TextEncoder().encode(clean);
      const strPtr = m._malloc(bytes.length + 1);
      const heap = new Uint8Array(m.HEAP16.buffer);
      heap.set(bytes, strPtr);
      heap[strPtr + bytes.length] = 0;
      const code = m._tts_speak(strPtr, FORMAT_11KHZ);
      m._free(strPtr);
      if (code !== 0) return null;
      const ptr = m._tts_get_buffer();
      const len = m._tts_get_buffer_length();
      if (!len) return null;
      // Copy out of the wasm heap (the view aliases memory that later calls
      // reuse) and convert Int16 → Float32.
      const i16 = new Int16Array(m.HEAP16.buffer, ptr, len);
      const pcm = new Float32Array(len);
      for (let i = 0; i < len; i++) pcm[i] = i16[i] / 32768;
      return { pcm, sampleRate: SAMPLE_RATE };
    } catch (e) {
      console.warn("[butler] DECtalk render failed", e);
      return null;
    }
  },
};
