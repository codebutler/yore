import { promiseFrom } from "../../../std/promise.ts";
import { playSystemTone, primeAudioForGesture } from "../../../platform/audio.ts";

// The shared score uses the selected host's tone output and master gain.
// Do not create an independent Tone.js context that bypasses volume/mute.
function chime(
  notes: readonly { frequency: number; delay: number; decay: number }[],
  waveform: "triangle" | "sine",
  volume: number,
) {
  try {
    if (!primeAudioForGesture()) return;
    for (const note of notes) playSystemTone({ ...note, waveform, volume, duration: 0 });
  } catch (error) {
    // Chimes must not turn an output-device failure into an unhandled boot rejection.
    console.warn("[system-sounds] output unavailable", error);
  }
}

/** Ascending C-major logon arpeggio, with the existing 130 ms note spacing. */
export function loginChime() {
  return promiseFrom(() => {
    chime(
      [
        { frequency: 523.251, delay: 0, decay: 0.5 },
        { frequency: 659.255, delay: 0.13, decay: 0.5 },
        { frequency: 783.991, delay: 0.26, decay: 0.5 },
        { frequency: 1046.502, delay: 0.39, decay: 0.75 },
      ],
      "triangle",
      0.16,
    );
  });
}

/** Descending G5/C5 logoff, through the same master output as logon. */
export function logoutChime() {
  return promiseFrom(() => {
    chime(
      [
        { frequency: 783.991, delay: 0, decay: 0.45 },
        { frequency: 523.251, delay: 0.16, decay: 0.6 },
      ],
      "sine",
      0.12,
    );
  });
}
