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
  // MacinTalk homages — the classic Mac novelty voices (Zarvox, Trinoids…)
  // evoked with eSpeak's Klatt/male/croak variants + pitch/rate. These are
  // *imitations*, not the real SoftVoice voices: that engine is a Win32-only
  // proprietary binary with no open reimplementation, so faithful playback
  // would mean either emulating the original m68k binary or a clean-room
  // resynthesis from the reverse-engineered voice tables. That investigation
  // lives in research/macintalk/. Until it lands, these give arbitrary-text
  // voices in the same spirit. eSpeak's "klatt" variant is at least the same
  // formant-synthesis family as the original.
  {
    id: "macintalk-zarvox",
    label: "MacinTalk — Zarvox (homage)",
    load: espeak,
    config: { variant: "klatt", pitch: 10, speed: 138 },
  },
  {
    id: "macintalk-trinoids",
    label: "MacinTalk — Trinoids (homage)",
    load: espeak,
    config: { variant: "klatt4", pitch: 58, speed: 168 },
  },
  {
    id: "macintalk-bruce",
    label: "MacinTalk — Bruce (homage)",
    load: espeak,
    config: { variant: "m3", pitch: 33, speed: 150 },
  },
  {
    id: "macintalk-junior",
    label: "MacinTalk — Junior (homage)",
    load: espeak,
    config: { variant: "f5", pitch: 78, speed: 172 },
  },
  {
    id: "macintalk-deranged",
    label: "MacinTalk — Deranged (homage)",
    load: espeak,
    config: { variant: "croak", pitch: 18, speed: 120 },
  },
];

export const DEFAULT_ENGINE = "espeak";

export function engineEntry(id) {
  return VOICE_ENGINES.find((e) => e.id === id) || VOICE_ENGINES[0];
}
