import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// TypeScript-only MIDI playback plumbing for Amp's own player UI (fetching a
// file, tracking play position for a scrub bar, per-note visualization).
// Not part of the Wren-reachable surface: a program plays a MIDI song
// through `Audio.synth().playSong` (sdk/system/audio.ts, which itself calls
// `unwrapRiffMidi` below) and reads its structure through `Midi.parse`
// (sdk/system/midi.ts) — both already cover what Tetris's looping theme and
// a Wren visualizer need, with no rAF poll of their own (a synth's own
// `position`/`duration` props and `SongEnded` event are enough).
//
// Three pieces Amp needs and used to inline:
//   1. Unwrap RIFF/RMID containers — FluidSynth's SMF reader expects the
//      raw 'MThd' header.
//   2. Compute a "skip to first audible note" offset — many MIDIs have
//      several seconds of CC / program-change setup before any note
//      actually plays. Without skipping, playback feels broken.
//   3. End-of-track detection from the backend audio position, on a timer
//      independent of window presentation, for Amp's progress bar.
//
// The runtime `Midi` parser from @tonejs/midi is loaded via <script> in
// index.html. Its shape is local to this integration instead of augmenting
// every Window in the project.

import { readAudioAsset } from "../platform/audio-assets.ts";
import { ensureMidiParser, parseMidi, type MidiFile } from "../platform/vendors/midi-parser.ts";

export type { MidiFile, MidiNote, MidiTrack } from "../platform/vendors/midi-parser.ts";

export function unwrapRiffMidi(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 20) return buffer;
  if (view.getUint32(0, false) !== 0x52494646 /* 'RIFF' */) return buffer;
  let i = 12; // skip 'RIFF' + size + 'RMID'
  while (i + 8 < view.byteLength) {
    const tag = String.fromCharCode(
      view.getUint8(i),
      view.getUint8(i + 1),
      view.getUint8(i + 2),
      view.getUint8(i + 3),
    );
    const size = view.getUint32(i + 4, true);
    if (tag === "data") return buffer.slice(i + 8, i + 8 + size);
    i += 8 + size;
  }
  return buffer;
}

// Quarter-second lead-in: we land just before the first note rather than
// exactly on it, so the synth has a beat to settle.
const SKIP_LEAD_SEC = 0.25;

export function firstNoteSec(midi: MidiFile) {
  let first = Infinity;
  for (const t of midi.tracks) {
    const note = t.notes[0];
    if (note && note.time < first) first = note.time;
  }
  return first === Infinity ? 0 : Math.max(0, first - SKIP_LEAD_SEC);
}

// Fetch a MIDI URL, unwrap RIFF if present, parse with @tonejs/midi, and
// return the bundle every backend needs to start playback. Throws on
// network or parse failure — callers should surface a user-visible error.
export async function loadMidiFile(url: URL | RequestInfo) {
  const buffer = unwrapRiffMidi(await readAudioAsset(url));
  await ensureMidiParser();
  const midi = parseMidi(buffer);
  return { midi, buffer, skipToSec: firstNoteSec(midi) };
}

// Check track end and the readout from the backend audio position independently
// of presentation. Visual updates follow frames and resume at the current audio
// position when a minimized window becomes visible again.
// Returns an opaque handle with .stop() — call it from pause/stop/destroy
// paths so the loop doesn't keep ticking on a backend that's no longer
// playing.
//
export function startPlaybackLoop({
  backend,
  midi,
  onClock,
  onTick,
  onEnd,
}: {
  backend: { playing: boolean; getPositionSec: () => number };
  midi: { duration: number };
  onClock?: (pos: number) => void;
  onTick?: (pos: number) => void;
  onEnd?: () => void;
}) {
  const scheduler = desktopEnvironment().services.scheduler;
  let cancelClock: (() => void) | null = null;
  let cancelFrame: (() => void) | null = null;
  let stopped = false;
  let ended = false;
  // Observers below can reentrantly stop playback or complete the song.
  const isStopped = () => stopped;
  const hasEnded = () => ended;
  function tickClock() {
    if (stopped) return;
    // Backend stopped externally (pause/stop/seek-then-pause): bail out
    // without firing onEnd — that's reserved for natural track end.
    if (!backend.playing) {
      cancelClock = null;
      cancelFrame?.();
      cancelFrame = null;
      return;
    }
    const pos = backend.getPositionSec();
    if (pos >= midi.duration) {
      cancelClock = null;
      cancelFrame?.();
      cancelFrame = null;
      if (!ended) {
        ended = true;
        onEnd?.();
      }
      return;
    }
    onClock?.(pos);
    if (!isStopped()) cancelClock = scheduler.delay(100, tickClock);
  }
  function tickFrame() {
    if (stopped || ended || !backend.playing) return;
    const pos = backend.getPositionSec();
    if (pos < midi.duration) onTick?.(pos);
    if (!isStopped() && !hasEnded()) cancelFrame = scheduler.frame(tickFrame);
  }
  cancelClock = scheduler.delay(100, tickClock);
  cancelFrame = scheduler.frame(tickFrame);
  return {
    stop() {
      stopped = true;
      cancelClock?.();
      cancelClock = null;
      cancelFrame?.();
      cancelFrame = null;
    },
  };
}
