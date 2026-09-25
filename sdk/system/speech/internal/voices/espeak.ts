// eSpeak voice engine — meSpeak (asm.js eSpeak). More intelligible than
// SAM but still a classic formant-synth robot. Fully offline once loaded;
// the ~3MB bundle is fetched lazily (only when this engine is selected).
// GPL — see vendor/mespeak/LICENSE.

import { stripMarkup } from "./text.ts";
import { parseWav } from "./wav.ts";

let speakToWav:
  | ((t: string, o?: Readonly<Record<string, string | number | undefined>>) => ArrayBuffer | null)
  | null = null;

// meSpeak voice options (e.g. { variant: 'f2' } / { variant: 'whisper' }),
// set by configure() so the registry's eSpeak variants share this engine.
let opts: Readonly<Record<string, string | number | undefined>> = {};

export default {
  id: "espeak",
  label: "eSpeak — classic synth",
  configure(cfg: Readonly<Record<string, string | number | undefined>>) {
    opts = cfg || {};
  },
  // Pull in the heavy meSpeak bundle once, on first use.
  async load() {
    if (!speakToWav) {
      ({ speakToWav } = await import("../../../../../vendor/mespeak/mespeak.mjs"));
    }
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number } | null>} */
  async render(text: string): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
    const clean = stripMarkup(text);
    if (!clean) return null;
    if (!speakToWav) await this.load();
    if (!speakToWav) return null;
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
