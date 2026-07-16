// Looping playback of the Tetris Theme A MIDI for the Tetris window.
//
// Uses the shared FluidSynthBackend class for synthesis (same engine =
// same sound as Amp), but on an independent instance so Tetris's music
// can't fight whatever the user has going in Amp. The shared midi-load
// helpers handle RIFF unwrap, parsing, and the skip-to-first-note
// offset that keeps the theme from feeling like it stalls before
// starting.
//
// FluidSynth's SMF player doesn't auto-loop; we poll the play head and
// restart when it nears the end (skipping any intro setup events).
//
// preload() kicks the heavy init off in the background so the music
// button starts feeling instant — call it from the game's create path.
// AudioContext creation still needs a user gesture, so the actual
// audioCtx.resume happens in start(), which any keystroke/click can
// trigger.

import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.js";
import { FluidSynthBackend } from "../../midi-fluidsynth.ts";
import { loadMidiFile, startPlaybackLoop } from "../../midi-playback.ts";

// Document-relative (no leading slash) so it resolves under a subpath host,
// not just at the origin root — matches the seeded-media path convention.
const MIDI_URL = "music/tetris-theme-a.mid";

let backend: FluidSynthBackend = null;
let midi: null = null;
let midiBuffer = null;
let skipToSec = 0;
let dest: { gain: { value: number; }; connect: (arg0: any) => void; disconnect: () => void; } = null;
let wantPlaying = false;
let muted = false;
let loop: { stop: any; } = null;
let initPromise: Promise<void> = null;

async function doInit() {
  ensureAudio();
  const ctx = getAudioCtx();
  // Don't await ctx.resume() here — autoplay policy may reject it before
  // the user gesture. start() resumes the context once the user toggles
  // music on; init can complete its async work without sound output.
  dest = ctx.createGain();
  dest.gain.value = muted ? 0 : 1;
  dest.connect(getMasterGain());
  backend = new FluidSynthBackend();
  // Run backend.init() and the MIDI fetch in parallel — neither depends
  // on the other until loadMidi.
  const [, loaded] = await Promise.all([backend.init(ctx, dest), loadMidiFile(MIDI_URL)]);
  midi = loaded.midi;
  midiBuffer = loaded.buffer;
  skipToSec = loaded.skipToSec;
  await backend.loadMidi(midi, midiBuffer);
}

export function preload() {
  if (initPromise || backend) return initPromise || Promise.resolve();
  initPromise = doInit().catch((e) => {
    console.warn("[tetris/audio] preload failed:", e);
    initPromise = null;
    backend?.dispose?.();
    backend = null;
    if (dest) {
      try {
        dest.disconnect();
      } catch {
        /* ignore */
      }
      dest = null;
    }
    throw e;
  });
  return initPromise;
}

function installLoop() {
  loop?.stop();
  loop = startPlaybackLoop({
    backend,
    midi,
    // No per-frame work to do — Tetris doesn't surface a position UI.
    onTick: undefined,
    onEnd: () => {
      if (!wantPlaying) return;
      backend
        .play(skipToSec)
        .then(() => {
          if (wantPlaying) installLoop();
        })
        .catch((e: any) => console.warn("[tetris/audio] loop restart failed:", e));
    },
  });
}

export async function start() {
  if (wantPlaying) return;
  wantPlaying = true;
  try {
    await preload();
  } catch {
    wantPlaying = false;
    return;
  }
  if (!wantPlaying) return; // cancelled while loading
  const ctx = getAudioCtx();
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      /* ignore */
    }
  }
  if (muted) return;
  try {
    await backend.play(skipToSec);
  } catch (e) {
    console.warn("[tetris/audio] play failed:", e);
    wantPlaying = false;
    return;
  }
  installLoop();
}

export function stop() {
  wantPlaying = false;
  loop?.stop();
  loop = null;
  if (backend) {
    try {
      backend.stop();
    } catch {
      /* ignore */
    }
  }
}

export function setMuted(m: any) {
  muted = !!m;
  if (!dest) return;
  dest.gain.value = muted ? 0 : 1;
  if (!backend) return;
  if (muted) {
    try {
      backend.pause();
    } catch {
      /* ignore */
    }
  } else if (wantPlaying) {
    backend.play(backend.getPositionSec?.() ?? skipToSec).catch(() => {
      /* ignore */
    });
  }
}

export function isMuted() {
  return muted;
}

export function isPlaying() {
  return !!(backend && wantPlaying && !muted && backend.playing);
}

// Desired-on state — true between start() and stop(), even while loading.
// game.js renders the music button off this so loading feels instant.
export function isOn() {
  return wantPlaying && !muted;
}

export function toggle() {
  if (wantPlaying) stop();
  else start();
}

// Free the synth + soundfont. Called when Tetris fully quits so the
// WASM memory + sample buffers don't linger.
export function dispose() {
  stop();
  if (backend) {
    try {
      backend.dispose();
    } catch {
      /* ignore */
    }
    backend = null;
  }
  if (dest) {
    try {
      dest.disconnect();
    } catch {
      /* ignore */
    }
    dest = null;
  }
  midi = null;
  midiBuffer = null;
  skipToSec = 0;
  initPromise = null;
}
