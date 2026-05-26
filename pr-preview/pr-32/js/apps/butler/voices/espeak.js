// eSpeak voice engine — meSpeak (asm.js eSpeak). More intelligible than
// SAM but still a classic formant-synth robot. Fully offline once loaded;
// the ~3MB bundle is fetched lazily (only when this engine is selected).
// GPL — see vendor/mespeak/LICENSE.

import { stripMarkup } from "./text.js";
import { parseWav } from "./wav.js";

let speakToWav = /** @type {((t: string) => ArrayBuffer | null) | null} */ (null);

export default {
  id: "espeak",
  label: "eSpeak — classic synth",
  // Pull in the heavy meSpeak bundle once, on first use.
  async load() {
    if (!speakToWav) {
      ({ speakToWav } = await import("../../../../vendor/mespeak/mespeak.mjs"));
    }
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text) {
    const clean = stripMarkup(text);
    if (!clean) return null;
    if (!speakToWav) await this.load();
    let wav;
    try {
      wav = speakToWav(clean);
    } catch (e) {
      console.warn("[butler] eSpeak render failed", e);
      return null;
    }
    if (!wav) return null;
    const { pcm, sampleRate } = parseWav(wav);
    return pcm.length ? { pcm, sampleRate } : null;
  },
};
