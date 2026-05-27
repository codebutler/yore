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

const sam = () => import("./sam.js");
const espeak = () => import("./espeak.js");

export const VOICE_ENGINES = [
  { id: "sam", label: "SAM — 1982 robot", load: sam },
  {
    id: "sam-littlerobot",
    label: "SAM — Little Robot",
    load: sam,
    config: { speed: 92, pitch: 60, throat: 190, mouth: 190 },
  },
  {
    id: "sam-elf",
    label: "SAM — Elf",
    load: sam,
    config: { speed: 72, pitch: 64, throat: 110, mouth: 160 },
  },
  { id: "espeak", label: "eSpeak — classic synth", load: espeak },
  { id: "espeak-female", label: "eSpeak — female", load: espeak, config: { variant: "f2" } },
  { id: "espeak-whisper", label: "eSpeak — whisper", load: espeak, config: { variant: "whisper" } },
  { id: "dectalk", label: "DECtalk — '90s (Paul)", load: () => import("./dectalk.js") },
  { id: "pico", label: "SVOX Pico — early Android", load: () => import("./pico.js") },
  { id: "flite", label: "Flite — diphone (SLT)", load: () => import("./flite.js") },
];

export const DEFAULT_ENGINE = "espeak";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
