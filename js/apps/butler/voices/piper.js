// Piper (VITS) neural voice — genuinely natural-sounding, via
// @diffusionstudio/vits-web (vendor/piper). NOT fully offline: on first
// use it fetches the ONNX runtime wasm (cdnjs), the phonemizer wasm
// (jsdelivr), and the ~63MB voice model (HuggingFace), cached in the
// browser afterwards. load() pre-fetches the model so the first utterance
// is just inference rather than a download.

import { stripMarkup } from "./text.js";
import { parseWav } from "./wav.js";

// A well-known natural English Piper voice (medium quality ≈ 63MB).
const VOICE_ID = "en_US-amy-medium";

let lib = /** @type {any} */ (null);

async function ensureLib(onProgress) {
  if (!lib) lib = await import("../../../../vendor/piper/piper.mjs");
  if (lib.download) {
    try {
      await lib.download(VOICE_ID, (p) => {
        if (p && p.total) onProgress?.(p.loaded / p.total);
      });
    } catch (e) {
      console.warn("[butler] Piper model prefetch failed", e);
    }
  }
  return lib;
}

export default {
  id: "piper",
  label: "Piper — neural (natural)",
  /** @param {(fraction: number) => void} [onProgress] */
  async load(onProgress) {
    await ensureLib(onProgress);
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text) {
    const clean = stripMarkup(text);
    if (!clean) return null;
    const l = await ensureLib();
    let blob;
    try {
      blob = await l.predict({ text: clean, voiceId: VOICE_ID });
    } catch (e) {
      console.warn("[butler] Piper render failed", e);
      return null;
    }
    const { pcm, sampleRate } = parseWav(await blob.arrayBuffer());
    return pcm.length ? { pcm, sampleRate } : null;
  },
};
