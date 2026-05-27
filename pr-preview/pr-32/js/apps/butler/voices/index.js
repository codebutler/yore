// Registry of Butler's selectable voice engines. Each entry is metadata +
// a lazy import thunk, so picking SAM never downloads the neural engines'
// onnxruntime / model machinery. A loaded engine module's default export
// is the engine object: { id, label, render(text) → {pcm, sampleRate},
// load?(onProgress) }. render is async; load() (optional) lets the neural
// engines fetch their model up front so the first utterance isn't slow.
//
// tts.js drives this; the Settings voice picker is populated straight from
// VOICE_ENGINES, so adding an engine here surfaces it in the menu.

// `sizeMb` is the rough first-use download (the picker surfaces it). Only
// set it where there's a sizeable fetch — SAM/eSpeak/DECtalk are tiny or
// bundled and effectively instant, so they're left blank; Piper pulls a
// model from HuggingFace on first use.
//
// Kokoro (kokoro-js) is intentionally not listed: its espeak-ng phonemizer
// runs in a Web Worker whose data file doesn't survive bundling into a
// single .mjs, so it feeds the model garbage phonemes ("fake Chinese"
// babble). The vendor/kokoro bundle is kept for now in case we revisit it.
export const VOICE_ENGINES = [
  { id: "sam", label: "SAM — 1982 retro robot", load: () => import("./sam.js") },
  { id: "espeak", label: "eSpeak — classic synth", load: () => import("./espeak.js") },
  { id: "dectalk", label: "DECtalk — '90s (Paul)", load: () => import("./dectalk.js") },
  { id: "piper", label: "Piper — neural (natural)", sizeMb: 63, load: () => import("./piper.js") },
];

export const DEFAULT_ENGINE = "sam";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
