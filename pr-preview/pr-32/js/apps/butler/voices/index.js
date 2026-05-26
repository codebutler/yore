// Registry of Butler's selectable voice engines. Each entry is metadata +
// a lazy import thunk, so picking SAM never downloads the neural engines'
// onnxruntime / model machinery. A loaded engine module's default export
// is the engine object: { id, label, render(text) → {pcm, sampleRate},
// load?(onProgress) }. render is async; load() (optional) lets the neural
// engines fetch their model up front so the first utterance isn't slow.
//
// tts.js drives this; the Settings voice picker is populated straight from
// VOICE_ENGINES, so adding an engine here surfaces it in the menu.

export const VOICE_ENGINES = [
  { id: "sam", label: "SAM — 1982 retro robot", load: () => import("./sam.js") },
  { id: "espeak", label: "eSpeak — classic synth", load: () => import("./espeak.js") },
  { id: "piper", label: "Piper — neural (natural)", load: () => import("./piper.js") },
  { id: "kokoro", label: "Kokoro — neural (best)", load: () => import("./kokoro.js") },
];

export const DEFAULT_ENGINE = "sam";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
