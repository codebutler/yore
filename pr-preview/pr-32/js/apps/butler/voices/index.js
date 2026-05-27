// Registry of Butler's selectable voice engines. Each entry is metadata +
// a lazy import thunk, so an engine's bundle only loads when it's picked.
// A loaded engine module's default export is the engine object:
// { id, label, render(text) → {pcm, sampleRate}, load?() }. render is
// async; load() (optional) warms the engine on selection.
//
// tts.js drives this; the Settings voice picker is populated straight from
// VOICE_ENGINES, so adding an engine here surfaces it in the menu.
//
// All three are formant synths — instant and offline. The neural engines
// (Piper, Kokoro) were removed: in-browser ONNX inference made every reply
// take seconds to synthesize, which isn't worth it for a chat companion.

export const VOICE_ENGINES = [
  { id: "sam", label: "SAM — 1982 retro robot", load: () => import("./sam.js") },
  { id: "espeak", label: "eSpeak — classic synth", load: () => import("./espeak.js") },
  { id: "dectalk", label: "DECtalk — '90s (Paul)", load: () => import("./dectalk.js") },
];

export const DEFAULT_ENGINE = "espeak";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
