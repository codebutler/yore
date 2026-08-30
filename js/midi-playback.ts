// Shared MIDI playback helpers. Used by both the Amp app and the
// Tetris in-window music.
//
// Three pieces every consumer needs and Amp had inlined:
//   1. Unwrap RIFF/RMID containers — FluidSynth's SMF reader expects the
//      raw 'MThd' header.
//   2. Compute a "skip to first audible note" offset — many MIDIs have
//      several seconds of CC / program-change setup before any note
//      actually plays. Without skipping, playback feels broken.
//   3. End-of-track detection via a requestAnimationFrame poll (NOT
//      setTimeout — that drifts and fires unreliably when the tab is
//      backgrounded). Amp branches on repeat mode; Tetris always
//      restarts the same track.
//
// The runtime `Midi` parser from @tonejs/midi is loaded via <script> in
// index.html. Its shape is local to this integration instead of augmenting
// every Window in the project.

interface TonejsMidiNote {
  time: number;
}
interface TonejsMidiTrack {
  notes: TonejsMidiNote[];
}
interface TonejsMidi {
  tracks: TonejsMidiTrack[];
  duration: number;
}
type MidiConstructor = new (buffer: ArrayBuffer) => TonejsMidi;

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

export function firstNoteSec(midi: TonejsMidi) {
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
  const res = await fetch(url);
  if (!res.ok) throw new Error("MIDI fetch failed: " + res.status + " " + url);
  const buffer = unwrapRiffMidi(await res.arrayBuffer());
  const Midi = (window as Window & { Midi?: MidiConstructor }).Midi;
  if (typeof Midi !== "function") {
    throw new Error("@tonejs/midi global Midi not loaded");
  }
  const midi = new Midi(buffer);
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
  let rafId: number | null = null;
  let stopped = false;
  let ended = false;
  function tick() {
    if (stopped) return;
    // Backend stopped externally (pause/stop/seek-then-pause): bail out
    // without firing onEnd — that's reserved for natural track end.
    if (!backend.playing) {
      rafId = null;
      return;
    }
    const pos = backend.getPositionSec();
    if (pos >= midi.duration) {
      rafId = null;
      if (!ended) {
        ended = true;
        onEnd?.();
      }
      return;
    }
    onTick?.(pos);
    rafId = requestAnimationFrame(tick);
  }
  rafId = requestAnimationFrame(tick);
  return {
    stop() {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
    },
  };
}
