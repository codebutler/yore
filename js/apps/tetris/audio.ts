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
//
// DOM-free (no-DOM gate, tsconfig.nodom.json): the real AudioContext/GainNode
// live behind sdk/platform/audio.ts's ensureAudio/getAudioCtx/getMasterGain
// seam. This module never names those DOM lib types. `ctx`/the freshly-created gain node
// stay uninferred locals (no type annotation) inside each function — under
// the real `dom` lib (tsconfig.json) they resolve to the genuine
// AudioContext/GainNode and get real checking; under the no-DOM lib
// (tsconfig.nodom.json) the DOM lib types themselves fail to resolve inside
// sdk/platform/audio.ts, so nothing here ever needs to name them. The one
// value that crosses a function boundary (`dest`, held across doInit()/setMuted()/
// dispose()) gets a declared, DOM-name-free structural type instead —
// mirrors groove/drums.ts's DrumDest pattern.

import { ensureAudio, getAudioCtx, getMasterGain } from "../../../sdk/platform/audio.ts";
import { FluidSynthBackend } from "../../midi-fluidsynth.ts";
import { loadMidiFile, startPlaybackLoop } from "../../midi-playback.ts";

// Document-relative (no leading slash) so it resolves under a subpath host,
// not just at the origin root — matches the seeded-media path convention.
const MIDI_URL = "music/tetris-theme-a.mid";

// The slice of the parsed-MIDI model (js/midi-playback.ts's loadMidiFile /
// js/midi-fluidsynth.ts's loadMidi) this module touches.
type MidiData = { duration: number; durationTicks?: number };

/** The slice of GainNode this module holds onto across calls (`dest`). */
interface TetrisGain {
  gain: { value: number };
  connect(dest: unknown): unknown;
  disconnect(): void;
}

let backend: FluidSynthBackend | null = null;
let midi: MidiData | null = null;
let skipToSec = 0;
let dest: TetrisGain | null = null;
let wantPlaying = false;
let muted = false;
let loop: ReturnType<typeof startPlaybackLoop> | null = null;
let initPromise: Promise<void> | null = null;

async function doInit() {
  ensureAudio();
  const ctx = getAudioCtx()!;
  // Don't await ctx.resume() here — autoplay policy may reject it before
  // the user gesture. start() resumes the context once the user toggles
  // music on; init can complete its async work without sound output.
  const gain = ctx.createGain();
  dest = gain;
  gain.gain.value = muted ? 0 : 1;
  gain.connect(getMasterGain()!);
  const fsBackend = new FluidSynthBackend();
  backend = fsBackend;
  // Run backend.init() and the MIDI fetch in parallel — neither depends
  // on the other until loadMidi.
  const [, loaded] = await Promise.all([fsBackend.init(ctx, gain), loadMidiFile(MIDI_URL)]);
  const loadedMidi: MidiData = loaded.midi;
  midi = loadedMidi;
  const buffer: ArrayBuffer = loaded.buffer;
  skipToSec = loaded.skipToSec;
  await fsBackend.loadMidi(loadedMidi, buffer);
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
  const activeBackend = backend;
  const activeMidi = midi;
  if (!activeBackend || !activeMidi) return;
  loop = startPlaybackLoop({
    backend: activeBackend,
    midi: activeMidi,
    // No per-frame work to do — Tetris doesn't surface a position UI.
    onTick: undefined,
    onEnd: () => {
      if (!wantPlaying) return;
      activeBackend
        .play(skipToSec)
        .then(() => {
          if (wantPlaying) installLoop();
        })
        .catch((e: unknown) => console.warn("[tetris/audio] loop restart failed:", e));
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
  const ctx = getAudioCtx()!;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      /* ignore */
    }
  }
  if (muted) return;
  if (!backend) return;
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

export function setMuted(m: boolean) {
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
  skipToSec = 0;
  initPromise = null;
}
