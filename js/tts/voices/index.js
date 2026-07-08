// Registry of the system's selectable voice engines. Each entry is
// metadata + a lazy import thunk, so an engine's bundle only loads when
// it's picked. A loaded engine module's default export is the engine
// object: { id, label, render(text) → {pcm, sampleRate}, load?() }.
// render is async; load() (optional) warms the engine on selection.
//
// js/tts/index.js drives this; voice pickers (Butler Settings, Text's
// Voice submenu) are populated straight from VOICE_ENGINES, so adding an
// engine here surfaces it everywhere.
//
// All are formant/diphone synths — instant and offline. The neural
// engines (Piper, Kokoro) were removed: in-browser ONNX inference made
// every utterance take seconds to synthesize.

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
  // MacinTalk 3 — the REAL classic-Mac voices (PlainTalk 1.2, 1994) run
  // bit-exact through the original 68k synthesizer under an emulator
  // (vendor/macintalk/). One shared engine module; `config.voice` picks the
  // voice file. All 19 shipped voices:
  ...[
    ["fred", "Fred"],
    ["kathy", "Kathy"],
    ["junior", "Junior"],
    ["ralph", "Ralph"],
    ["princess", "Princess"],
    ["zarvox", "Zarvox"],
    ["trinoids", "Trinoids"],
    ["whisper", "Whisper"],
    ["deranged", "Deranged"],
    ["albert", "Albert"],
    ["bahh", "Bahh"],
    ["boing", "Boing"],
    ["bubbles", "Bubbles"],
    ["cellos", "Cellos"],
    ["pipe_organ", "Pipe Organ"],
    ["bells", "Bells"],
    ["good_news", "Good News"],
    ["bad_news", "Bad News"],
    ["hysterical", "Hysterical"],
  ].map(([voice, name]) => ({
    id: `macintalk-${voice}`,
    label: `MacinTalk — ${name}`,
    load: () => import("./macintalk.js"),
    config: { voice },
  })),
];

export const DEFAULT_ENGINE = "espeak";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
