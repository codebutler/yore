// OS-level system sounds (login, logout), synthesized on the shared desktop
// audio graph via playSystemTone — so master volume and mute apply, which
// the old Tone.js `toDestination()` path skipped. No audio files. Best-effort:
// outside a user gesture (a suspended context) the chime is dropped rather
// than queued to burst on the next click.

import {
  playSystemTone,
  primeAudioForGesture,
  type SystemToneOptions,
} from "../sdk/platform/audio.ts";

const C5 = 523.25;
const E5 = 659.25;
const G5 = 783.99;
const C6 = 1046.5;

const bell = (frequency: number, delay: number, decay: number): SystemToneOptions => ({
  frequency,
  delay,
  decay,
  duration: decay,
  volume: 0.12,
  waveform: "triangle",
});

/** XP-style ascending C-major arpeggio with a bell-like (triangle) timbre. */
export const LOGIN_CHIME: readonly SystemToneOptions[] = [
  bell(C5, 0, 0.3),
  bell(E5, 0.13, 0.3),
  bell(G5, 0.26, 0.3),
  bell(C6, 0.39, 0.6),
];

/** Descending two-note logoff — gentle and final, softer than login. */
export const LOGOUT_CHIME: readonly SystemToneOptions[] = [
  { frequency: G5, delay: 0, decay: 0.25, duration: 0.25, volume: 0.09, waveform: "sine" },
  { frequency: C5, delay: 0.16, decay: 0.4, duration: 0.4, volume: 0.09, waveform: "sine" },
];

function play(steps: readonly SystemToneOptions[]): void {
  if (!primeAudioForGesture()) return;
  for (const step of steps) playSystemTone(step);
}

// Played when the user clicks "Log On" — both on first-run boot and on
// switch-user via the Start menu's Log Off item.
export async function loginChime(): Promise<void> {
  play(LOGIN_CHIME);
}

// Played the moment the Log Off curtain appears (before the relog panel).
export async function logoutChime(): Promise<void> {
  play(LOGOUT_CHIME);
}
