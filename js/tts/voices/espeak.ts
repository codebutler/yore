// eSpeak voice engine — meSpeak (asm.js eSpeak). More intelligible than
// SAM but still a classic formant-synth robot. Fully offline once loaded;
// the ~3MB bundle is fetched lazily (only when this engine is selected).
// GPL — see vendor/mespeak/LICENSE.

import { stripMarkup } from "./text.ts";
import { parseWav } from "./wav.ts";

let speakToWav: (arg0: string, arg1: {}) => any = (null as ((t: string, o?: object) => ArrayBuffer | null) | null);

// meSpeak voice options (e.g. { variant: 'f2' } / { variant: 'whisper' }),
// set by configure() so the registry's eSpeak variants share this engine.
let opts = {};

export default {
  id: "espeak",
  label: "eSpeak — classic synth",
  configure(cfg: {}) {
    opts = cfg || {};
  },
  // Pull in the heavy meSpeak bundle once, on first use.
  async load() {
    if (!speakToWav) {
      ({ speakToWav } = await import("../../../vendor/mespeak/mespeak.mjs"));
    }
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: any): Promise<{ pcm: Float32Array; sampleRate: number; } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    if (!speakToWav) await this.load();
    let wav;
    try {
      wav = speakToWav(clean, opts);
    } catch (e) {
      console.warn("[butler] eSpeak render failed", e);
      return null;
    }
    if (!wav) return null;
    const { pcm, sampleRate } = parseWav(wav);
    return pcm.length ? { pcm, sampleRate } : null;
  },
};
