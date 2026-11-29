// Buzz's sounds: sign-on/sign-off chimes, the message ding and the invite
// knock, each a few notes of the desktop's own synthesizer
// (`sdk/system/audio.ts`'s `tone`), so they play on every host. They were
// Tone.js recipes once; Tone needs a browser Web Audio graph, and the native
// desktop has none, so Buzz was silent there.

import { promiseFrom } from "../../../std/promise.ts";
import { getAppValue } from "../../../system/prefs.ts";
import { now, tone } from "../../../system/audio.ts";
import { isPageHidden } from "../../../platform/lifecycle.ts";

// Note frequencies (equal temperament, A4 = 440 Hz).
const C5 = 523.25;
const G5 = 783.99;
const A5 = 880;
const D6 = 1174.66;
/** Tone.js's -8 dB synth volume. */
const CHIME = 0.4;

/** Plays a sound; a sound that cannot play is a warning, never a failure of
 *  the chat code awaiting it (message handling awaits the ding). */
function play(name: string, sound: () => void): void {
  if (!isAllowed()) return;
  try {
    sound();
  } catch (error) {
    console.warn(`[Buzz] ${name} failed`, error);
  }
}

/** Two plucked sine notes, the second `gap` seconds after the first. */
function chime(first: number, second: number, gap: number, decay: number): void {
  const t = now();
  tone({ freq: first, decay, volume: CHIME, at: t });
  tone({ freq: second, decay: decay * 1.3, volume: CHIME, at: t + gap });
}

function isAllowed(): boolean {
  if (isPageHidden()) return false;
  // Buzz's Preferences keep the sounds switch under Prefs ("buzz").
  if (getAppValue("buzz", "soundsEnabled") === false) return false;
  return true;
}

// Sign-on / sign-off form a matched pair: same two sine notes, reversed.
// Rising = arrival, falling = departure. Function names retain the
// AIM "door" framing for historical continuity with the presence code.
export function doorOpen(): Promise<void> {
  return promiseFrom(() => {
    play("doorOpen", () => {
      chime(C5, G5, 0.12, 0.18);
    });
  });
}

export function doorSlam(): Promise<void> {
  return promiseFrom(() => {
    play("doorSlam", () => {
      chime(G5, C5, 0.12, 0.18);
    });
  });
}

export function messageDing(): Promise<void> {
  return promiseFrom(() => {
    play("messageDing", () => {
      chime(A5, D6, 0.09, 0.12);
    });
  });
}

/** Two soft thumps: pink noise through a low-pass, as a knuckle on a door. */
export function knock(): Promise<void> {
  return promiseFrom(() => {
    play("knock", () => {
      const t = now();
      for (const at of [t, t + 0.18])
        tone({
          type: "noise",
          noise: "pink",
          decay: 0.08,
          volume: 0.35,
          at,
          filter: { type: "lowpass", freq: 250 },
        });
    });
  });
}
