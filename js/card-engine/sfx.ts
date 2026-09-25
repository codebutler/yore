// Synthesized sound effects shared by Solitaire + Hearts. Web Audio
// synthesis, no samples.
// Lazy-creates its own audio graph on first play (must happen inside a
// user gesture, which clicking/dragging a card always is).
//
// Cues:
//   deal    — soft pop, dealing a card
//   flip    — paper flutter (filtered noise)
//   place   — clean tap, dropping into a slot
//   invalid — short downward chirp
//   win     — small ascending arpeggio
//
// Master mute lives in localStorage as yore-cards-muted. App's "mute"
// toggle just calls setMuted(); state survives reloads.

import { storage } from "../../sdk/system/prefs/app-state.ts";
import { createAudioSynthBus } from "../../sdk/platform/audio-synth.ts";

const synth = createAudioSynthBus();
let muted = storage.getBool("yore-cards-muted", false);
synth.setGain(muted ? 0 : 0.5);

export function isMuted() {
  return muted;
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("yore-cards-muted", muted);
  synth.setGain(muted ? 0 : 0.5);
}

export function play(cue: string) {
  // Keep the old lazy-context behavior: even a muted cue primes the graph,
  // while the per-card gain still prevents any sound from reaching the user.
  synth.prime();
  if (muted) return;
  switch (cue) {
    case "deal":
      synth.playTone(440, 0.06, "triangle", 0.12);
      synth.playNoise(0.05, 2400, 0.08, "white");
      break;
    case "flip":
      synth.playNoise(0.06, 3500, 0.14, "pink");
      break;
    case "place":
      synth.playTone(700, 0.04, "square", 0.06);
      synth.playTone(280, 0.08, "sine", 0.1);
      break;
    case "invalid":
      // descending chirp
      synth.playSweep(360, 120, 0.15, "sawtooth", 0.1);
      break;
    case "win":
      // Major arpeggio C-E-G-C
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        setTimeout(() => {
          if (!muted) synth.playTone(f, 0.18, "triangle", 0.16);
        }, i * 90);
      });
      break;
  }
}
