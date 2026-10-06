// Looping playback of the Tetris Theme A MIDI for the Tetris window, on the
// desktop's General MIDI synthesizer (sdk/system/audio.ts's `synth()` — the
// same FluidSynth engine and SoundFont as Amp, on an instance of its own so
// Tetris's music can't fight whatever the user has going in Amp). The synth
// loops the song from its first note and pauses/resumes it for the mute.
//
// preload() kicks the heavy init (the SoundFont) off in the background so the
// music button starts feeling instant — call it from the game's create path.
// The browser still holds sound until a user gesture; the synth resumes the
// context when a song starts, which any keystroke/click can trigger.

import { synth, type Synth } from "../../sdk/system/audio.ts";

// Document-relative (no leading slash) so it resolves under a subpath host,
// not just at the origin root — matches the seeded-media path convention.
const MIDI_URL = "music/tetris-theme-a.mid";

let player: Synth | null = null;
let song: Uint8Array | null = null;
let loaded = false; // the song is on the synth (paused or playing)
let wantPlaying = false;
let muted = false;
let initPromise: Promise<void> | null = null;

async function doInit() {
  const [s, bytes] = await Promise.all([
    synth(),
    fetch(MIDI_URL).then(async (r) => {
      if (!r.ok) throw new Error(`MIDI fetch failed: ${r.status} ${MIDI_URL}`);
      return new Uint8Array(await r.arrayBuffer());
    }),
  ]);
  player = s;
  song = bytes;
}

export function preload() {
  if (initPromise || player) return initPromise || Promise.resolve();
  initPromise = doInit().catch((e) => {
    console.warn("[tetris/audio] preload failed:", e);
    initPromise = null;
    player?.close();
    player = null;
    throw e;
  });
  return initPromise;
}

async function play() {
  if (!player || !song) return;
  if (loaded) await player.resumeSong();
  else {
    await player.playSong(song, { loop: true });
    loaded = true;
  }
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
  if (!wantPlaying || muted) return; // cancelled while loading, or muted
  try {
    await play();
  } catch (e) {
    console.warn("[tetris/audio] play failed:", e);
    wantPlaying = false;
  }
}

export function stop() {
  wantPlaying = false;
  loaded = false;
  player?.stopSong();
}

export function setMuted(m: boolean) {
  muted = !!m;
  if (!player) return;
  if (muted) player.pauseSong();
  else if (wantPlaying) play().catch(() => {});
}

export function isMuted() {
  return muted;
}

export function isPlaying() {
  return !!(player && wantPlaying && !muted && player.playing);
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
  player?.close();
  player = null;
  song = null;
  initPromise = null;
}
