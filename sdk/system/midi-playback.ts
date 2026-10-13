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
//   3. End-of-track detection via a requestAnimationFrame poll (NOT
//      setTimeout — that drifts and fires unreliably when the tab is
//      backgrounded), for Amp's own progress bar.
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
    if (t.notes.length && t.notes[0].time < first) first = t.notes[0].time;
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

// Drive a rAF-paced poll loop over a playing backend, firing onTick each
// frame and onEnd once when the play head reaches the MIDI's duration.
// Returns an opaque handle with .stop() — call it from pause/stop/destroy
// paths so the loop doesn't keep ticking on a backend that's no longer
// playing.
//
// rAF (not setTimeout) is essential: setTimeout drifts, fires sluggishly
// under load, and pauses in backgrounded tabs — onEnd would miss the end
// and looping would stall.
export function startPlaybackLoop({
  backend,
  midi,
  onTick,
  onEnd,
}: {
  backend: { playing: boolean; getPositionSec: () => number };
  midi: { duration: number };
  onTick?: (pos: number) => void;
  onEnd?: () => void;
}) {
  let cancelFrame: (() => void) | null = null;
  let stopped = false;
  let ended = false;
  function tick() {
    if (stopped) return;
    // Backend stopped externally (pause/stop/seek-then-pause): bail out
    // without firing onEnd — that's reserved for natural track end.
    if (!backend.playing) {
      cancelFrame = null;
      return;
    }
    const pos = backend.getPositionSec();
    if (pos >= midi.duration) {
      cancelFrame = null;
      if (!ended) {
        ended = true;
        onEnd?.();
      }
      return;
    }
    onTick?.(pos);
    cancelFrame = desktopEnvironment().services.scheduler.frame(tick);
  }
  cancelFrame = desktopEnvironment().services.scheduler.frame(tick);
  return {
    stop() {
      stopped = true;
      cancelFrame?.();
      cancelFrame = null;
    },
  };
}
