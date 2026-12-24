import { storage } from "../../sdk/system/prefs/app-state.ts";
import { soundFontUrl } from "../../sdk/system/audio.ts";
import { createAudioTask } from "../../sdk/system/audio/backends.ts";
// MIDI playback backend abstraction.
//
// A backend hides the differences between MIDI engines from the scheduler
// in midi-player.js. The scheduler only calls four methods:
//   - init(audioCtx, destination)  one-time setup; lazy-load CDN scripts; wire
//                                  output into the master gain
//   - prepare(midi)                per-MIDI setup (e.g. load instruments)
//   - isReady(midi)                sync flag for "Loading…" UI
//   - scheduleNote(track, note, when)
//   - silenceAll()                 stop pending + held notes immediately
//
// `init()` acquires the shared platform audio graph internally; callers never
// pass native audio nodes across the application boundary. Backends live in
// their own files and are dynamically imported by name so the unused one
// isn't downloaded.

import type { MidiFile } from "../../sdk/system/midi-playback.ts";

export type AmpMidi = MidiFile;

export interface AmpBackend {
  playing: boolean;
  onError?: (error: unknown) => void;
  init(): Promise<void>;
  dispose?(): void | Promise<void>;
  cancelPending?(): void;
  loadMidi(midi: AmpMidi, midiArrayBuffer: ArrayBuffer, file?: string): Promise<void>;
  isReady(midi?: AmpMidi): boolean;
  play(fromSec: number): Promise<void>;
  pause(): void;
  stop(): void;
  seek(toSec: number): void;
  getPositionSec(): number;
  getLatencySec?(): number;
  setChannelMuted?(channel: number, muted: boolean): void;
  getCatChannels?(): number[];
}

const reportedAmpFailures = new WeakSet<Promise<unknown>>();

/** Detached Amp work has no awaiting UI caller; report its original failure
 * once, containing failures from the diagnostic sink itself. */
export function observeAmpFailure(completion: Promise<unknown>, label: string): void {
  if (reportedAmpFailures.has(completion)) return;
  reportedAmpFailures.add(completion);
  void completion.then(
    () => {
      reportedAmpFailures.delete(completion);
    },
    async (error: unknown) => {
      const logger: { error(...args: unknown[]): unknown } = console;
      try {
        await Promise.resolve(logger.error(label, error));
      } catch {
        // Diagnostic failure cannot create a second detached rejection.
      } finally {
        reportedAmpFailures.delete(completion);
      }
    },
  );
}

/** A scrub is synchronous; its resumed synth work reports through the current
 * playback owner, with detached/reporting failures using the shared observer. */
export function observeSeekCompletion(
  backend: { onError?: (error: unknown) => unknown },
  completion: Promise<unknown>,
): void {
  const reported = completion.catch((error: unknown) => {
    if (backend.onError) return backend.onError(error);
    throw error;
  });
  observeAmpFailure(reported, "[amp] seek failed:");
}

/** What the display says when something does not play. */
export function playbackTrouble(error: unknown): string {
  if (!(error instanceof Error)) return `Playback failed: ${String(error)}`;
  return "code" in error && error.code === "NO_SOUND_OUTPUT"
    ? error.message
    : `Playback failed: ${error.message}`;
}

export async function createBackend(name: string): Promise<AmpBackend> {
  const soundfont = soundFontUrl();
  const selectedTask = createAudioTask(new URL("./backend-task.ts", import.meta.url).href, {
    name,
    soundfont,
  });
  if (!selectedTask) return createLocalBackend(name, soundfont);
  const task = selectedTask;
  let position = 0,
    cat: number[] = [],
    ready = false,
    playing = false;
  let revision = 0,
    closed = false;
  let onError: ((error: unknown) => void) | undefined;
  type Snapshot = { position: number; cat: number[] };
  function snapshot(value: Snapshot) {
    position = value.position;
    cat = value.cat;
  }
  task.onSnapshot = (value) => {
    snapshot(value as Snapshot);
  };
  // No failure is kept: a computer without sound may have an output by the
  // next song, and a task that is gone says so at every call.
  task.onError = (error) => {
    playing = false;
    onError?.(error);
  };
  function check() {
    if (closed) throw new Error("MIDI backend disposed");
  }
  async function call(method: string, args: unknown[] = []) {
    check();
    const generation = revision;
    const value = await task.call<Snapshot>(method, args);
    if (!closed && generation === revision) snapshot(value);
  }
  function change(method: string, args: unknown[] = []) {
    void call(method, args).catch((error: unknown) => {
      playing = false;
      if (!closed) {
        task.setRunning(false);
        onError?.(error);
      }
    });
  }
  return {
    get onError() {
      return onError;
    },
    set onError(value) {
      onError = value;
    },
    get playing() {
      return playing;
    },
    set playing(value) {
      playing = value;
    },
    async init() {
      await task.call("pause");
      ready = true;
    },
    async loadMidi(midi, bytes, file) {
      revision++;
      task.setRunning(false);
      playing = false;
      const data: AmpMidi = {
        duration: midi.duration,
        durationTicks: midi.durationTicks,
        tracks: midi.tracks.map((track) => ({
          name: track.name,
          channel: track.channel,
          instrument: {
            number: track.instrument.number,
            name: track.instrument.name,
            percussion: track.instrument.percussion,
          },
          notes: track.notes.map((note) => ({
            time: note.time,
            duration: note.duration,
            midi: note.midi,
            name: note.name,
            velocity: note.velocity,
          })),
        })),
      };
      const override: unknown = file ? storage.getJson("yore-hybrid-channels:" + file, null) : null;
      await call("load", [data, bytes, file, override]);
    },
    isReady: () => {
      check();
      return ready;
    },
    async play(seconds) {
      const generation = ++revision;
      await call("play", [seconds]);
      if (generation !== revision) return;
      playing = true;
      task.setRunning(true);
    },
    pause() {
      revision++;
      const at = Math.max(0, position - task.queuedSeconds);
      task.setRunning(false);
      playing = false;
      position = at;
      change("pause");
      change("seek", [at]);
    },
    stop() {
      revision++;
      task.setRunning(false);
      playing = false;
      position = 0;
      change("stop");
    },
    seek(seconds) {
      const generation = ++revision;
      const resume = playing;
      task.setRunning(false);
      position = seconds;
      void call("seek", [seconds])
        .then(() => {
          if (!closed && generation === revision && resume && playing) task.setRunning(true);
        })
        .catch((error: unknown) => {
          playing = false;
          if (!closed) onError?.(error);
        });
    },
    getPositionSec() {
      check();
      return Math.max(0, position - task.queuedSeconds);
    },
    getLatencySec: () => 0, // Position already follows consumed frames.
    setChannelMuted: (channel, muted) => {
      change("mute", [channel, muted]);
    },
    getCatChannels: () => cat,
    cancelPending: () => {
      task.cancelPending();
    },
    async dispose() {
      closed = true;
      revision++;
      playing = false;
      await task.dispose();
    },
  };
}

export async function createLocalBackend(
  name: string,
  soundfont: string,
  override?: (file: string) => Set<number> | null,
): Promise<AmpBackend> {
  if (name === "fluidsynth") {
    const { FluidSynthBackend } = await import("../../sdk/system/audio/fluid-synth.ts");
    return new FluidSynthBackend(soundfont);
  }
  if (name === "soundfont") {
    const { SoundfontBackend } = await import("./backend-soundfont.ts");
    return new SoundfontBackend();
  }
  if (name === "hybrid") {
    const { HybridBackend } = await import("./backend-hybrid.ts");
    return new HybridBackend(override);
  }
  throw new Error("Unknown backend: " + name);
}
