// Kokoro neural voice — the most natural of the lot, via kokoro-js
// (+ transformers.js), vendor/kokoro. Heaviest + not offline: fetches the
// Kokoro-82M ONNX model (~80MB q8) from HuggingFace and onnxruntime wasm
// from jsdelivr on first use, cached afterwards.
//
// Defaults to the WebGPU backend — Butler already requires WebGPU for the
// LLM, and it sidesteps the bundled wasm proxy-worker (whose URL would
// resolve next to the vendored bundle and 404). Falls back to wasm.

import { stripMarkup } from "./text.js";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const VOICE = "af_heart";

let tts = /** @type {any} */ (null);
let loading = /** @type {Promise<any> | null} */ (null);

async function ensureModel(onProgress) {
  if (tts) return tts;
  if (!loading) {
    loading = (async () => {
      const { KokoroTTS } = await import("../../../../vendor/kokoro/kokoro.mjs");
      const opts = (device) => ({
        dtype: "q8",
        device,
        progress_callback: (p) => {
          if (p && p.status === "progress" && p.total) {
            onProgress?.(p.loaded / p.total);
          }
        },
      });
      try {
        return await KokoroTTS.from_pretrained(MODEL_ID, opts("webgpu"));
      } catch (e) {
        console.warn("[butler] Kokoro WebGPU init failed, trying wasm", e);
        return await KokoroTTS.from_pretrained(MODEL_ID, opts("wasm"));
      }
    })();
  }
  tts = await loading;
  return tts;
}

export default {
  id: "kokoro",
  label: "Kokoro — neural (best)",
  /** @param {(fraction: number) => void} [onProgress] */
  async load(onProgress) {
    await ensureModel(onProgress);
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text) {
    const clean = stripMarkup(text);
    if (!clean) return null;
    const model = await ensureModel();
    let audio;
    try {
      audio = await model.generate(clean, { voice: VOICE });
    } catch (e) {
      console.warn("[butler] Kokoro render failed", e);
      return null;
    }
    const pcm = audio?.audio;
    if (!pcm || !pcm.length) return null;
    return { pcm, sampleRate: audio.sampling_rate || 24000 };
  },
};
