// DECtalk voice engine — the classic '90s Klatt synth ("Perfect Paul",
// the Stephen Hawking voice), via @dectalk/dectalk's single-threaded
// WebAssembly build (vendor/dectalk). No worker / no SharedArrayBuffer, so
// it runs on a plain static host; the ~1MB wasm loads once and it's then
// fully offline. Renders raw Int16 PCM at 11025 Hz.

import { stripMarkup } from "./text.js";

const SAMPLE_RATE = 11025;
const FORMAT_11KHZ = 0x0001;

let modulePromise = /** @type {Promise<any> | null} */ (null);

function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const { ModuleFactory } = await import(
        "../../../../vendor/dectalk/dectalk.mjs"
      );
      const wasmUrl = new URL(
        "../../../../vendor/dectalk/DECtalkMini.wasm",
        import.meta.url,
      ).href;
      const m = await new Promise((resolve) => {
        ModuleFactory({
          locateFile: (p) => (p.endsWith(".wasm") ? wasmUrl : p),
          onRuntimeInitialized() {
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
  async render(text) {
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
      if (m._tts_speak(clean, FORMAT_11KHZ) !== 0) return null;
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
