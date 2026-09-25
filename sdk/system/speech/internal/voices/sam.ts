// SAM voice engine — the 1982 Software Automatic Mouth. Pure-JS, renders
// synchronously to a Float32 PCM buffer at 22050 Hz. See vendor/sam/.
//
// The cached SamJs instance lives at module scope intentionally: engine
// modules are loaded once (lazily, via voices/index.js) and act as shared
// renderers that outlive any single Butler launch — the same service-
// registry exception the app model carves out. SAM's instance is cheap;
// for the neural engines this caching is what avoids re-downloading the
// model on every relaunch.

import { SamJs } from "../../../../../vendor/sam/sam.mjs";
import { stripMarkup } from "./text.ts";

const DEFAULT_VOICE = { speed: 72, pitch: 64, throat: 128, mouth: 128 };
const SAMPLE_RATE = 22050;
// SAM is 8-bit and buzzy; a gentle low-pass (handled in tts.js) shaves the
// high-frequency grit/aliasing while leaving the speech formants intact.
const LOWPASS_HZ = 5500;

// Current voice params — swapped by configure() so the registry's SAM
// presets (Elf, Little Robot, …) share this one engine module.
let voice = DEFAULT_VOICE;

// SAM's reciter only understands letters, digits and basic punctuation and
// throws on a bare "*", so strip markup then drop other symbols it mangles.
export function sanitizeForSam(text: string) {
  return stripMarkup(text)
    .replace(/[`_~^#|<>{}[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let sam: SamJs | null = null;

export default {
  id: "sam",
  label: "SAM — 1982 retro robot",
  // Apply a preset (speed/pitch/throat/mouth); rebuilds on next render.
  configure(cfg: Readonly<Record<string, string | number | undefined>>) {
    voice = {
      speed: Number(cfg.speed ?? DEFAULT_VOICE.speed),
      pitch: Number(cfg.pitch ?? DEFAULT_VOICE.pitch),
      throat: Number(cfg.throat ?? DEFAULT_VOICE.throat),
      mouth: Number(cfg.mouth ?? DEFAULT_VOICE.mouth),
    };
    sam = null;
  },
  /** @returns {Promise<{ pcm: Float32Array, sampleRate: number, lowpass?: number } | null>} */
  async render(
    text: string,
  ): Promise<{ pcm: Float32Array; sampleRate: number; lowpass?: number } | null> {
    const clean = sanitizeForSam(text);
    if (!clean) return null;
    if (!sam) sam = new SamJs(voice);
    let pcm: Float32Array | boolean;
    try {
      pcm = sam.buf32(clean) as Float32Array | boolean;
    } catch (e) {
      console.warn("[butler] SAM render failed", e);
      return null;
    }
    // buf32 returns false on failure; guard non-arrays + empties too.
    if (!pcm || !(pcm instanceof Float32Array) || !pcm.length) {
      return null;
    }
    return {
      pcm: pcm as Float32Array,
      sampleRate: SAMPLE_RATE,
      lowpass: LOWPASS_HZ,
    };
  },
};
