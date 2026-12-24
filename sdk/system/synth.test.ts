// The songs of `Audio.synth()`: what a pause, a stop and a missing sound
// output do to one, at each moment on its way.
import { afterEach, expect, test } from "bun:test";
import { bindAudioHost, NoSoundOutputError, type AudioHost } from "../platform/audio-host.ts";
import { bindMidiSynthFactory, type MidiSynthBackend } from "../platform/midi-synth.ts";
import type { UiEnvironment, UiScheduler } from "../platform/ui-environment.ts";
import { synth } from "./audio.ts";
import { installDesktopEnvironment } from "./environment/internal/ui-environment.ts";

/** Its bytes are nobody's here: `parsed` is what the parser finds in it. */
const SONG = new Uint8Array(20);
/** One note, from 1 to 1.5 seconds: it is played from 0.75. */
const parsed = { duration: 1.5, tracks: [{ notes: [{ time: 1, duration: 0.5 }] }] };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const settled = () => new Promise((done) => setTimeout(done, 0));

/** A synthesizer over a backend whose `load` and `play` can be held back, on a
 *  computer whose sound output can come later. */
async function player() {
  const calls: string[] = [];
  const held: { load: Promise<null> | null; play: Promise<null> | null } = {
    load: null,
    play: null,
  };
  const listeners = new Set<() => void>();
  let playing = false;
  let position = 0;
  const backend: MidiSynthBackend = {
    get playing() {
      return playing;
    },
    init: () => Promise.resolve(),
    noteOn() {},
    noteOff() {},
    programChange() {},
    allNotesOff() {},
    async loadMidi() {
      await held.load;
      position = 0;
    },
    // It plays when its thread has said so, whatever was asked meanwhile.
    async play(from) {
      calls.push(`play ${String(from)}`);
      await held.play;
      position = from;
      playing = true;
    },
    pause() {
      if (playing) calls.push("pause");
      playing = false;
    },
    stop() {
      if (playing) calls.push("stop");
      playing = false;
      position = 0;
    },
    getPositionSec: () => position,
    dispose() {
      playing = false;
    },
  };
  const host: AudioHost = {
    ensure() {},
    setGain() {},
    playPcm() {},
    createPlayer: () => ({ play() {}, close() {} }),
    whenOutput(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: "running",
    time: 0,
    sampleRate: 48000,
  };
  const scheduler = { frame: () => () => {}, delay: () => () => {} } as unknown as UiScheduler;
  const realm = globalThis as { Midi?: unknown };
  const { Midi } = realm;
  realm.Midi = function () {
    return parsed;
  };
  cleanups.push(
    () => {
      realm.Midi = Midi;
    },
    installDesktopEnvironment({ disposed: false, services: { scheduler } } as UiEnvironment),
    bindAudioHost(host),
    bindMidiSynthFactory(() => backend),
  );
  const song = await synth();
  cleanups.push(() => {
    song.close();
  });
  return {
    song,
    calls,
    /** Holds back the next `load` or `play`; the answer lets it go. */
    hold: (what: "load" | "play") => {
      const gate = Promise.withResolvers<null>();
      held[what] = gate.promise;
      return async () => {
        held[what] = null;
        gate.resolve(null);
        await settled();
      };
    },
    at: (seconds: number) => {
      position = seconds;
    },
    outputGoes: () => {
      playing = false;
      backend.onSongFailed?.(new NoSoundOutputError());
    },
    outputComes: async () => {
      const waited = Array.from(listeners);
      listeners.clear();
      for (const listener of waited) listener();
      await settled();
    },
    waiting: () => listeners.size,
  };
}

test("a song paused while it is just starting stays silent, and goes on from there", async () => {
  const { song, calls, hold } = await player();
  const release = hold("play");
  const started = song.playSong(SONG);
  await settled();
  expect(calls).toEqual(["play 0.75"]);
  song.pauseSong();
  await release();
  await started;
  expect(song.playing).toBe(false);
  expect(calls).toEqual(["play 0.75", "pause"]);
  await song.resumeSong();
  expect(song.playing).toBe(true);
  expect(calls).toEqual(["play 0.75", "pause", "play 0.75"]);
});

test("a song paused while it is loaded starts when it is to go on", async () => {
  const { song, calls, hold } = await player();
  const release = hold("load");
  const started = song.playSong(SONG, { fromSeconds: 1.25 });
  await settled();
  song.pauseSong();
  await release();
  await started;
  expect([song.playing, calls]).toEqual([false, []]);
  await song.resumeSong();
  expect([song.playing, calls]).toEqual([true, ["play 1.25"]]);
});

test("a pause that is taken back on the way there leaves the song playing", async () => {
  const { song, hold } = await player();
  const loaded = hold("load");
  const started = song.playSong(SONG);
  await settled();
  song.pauseSong();
  await song.resumeSong();
  const plays = hold("play");
  await loaded();
  song.pauseSong();
  const again = song.resumeSong();
  await plays();
  await Promise.all([started, again]);
  expect(song.playing).toBe(true);
});

test("a song stopped while it is just starting does not play", async () => {
  const { song, hold } = await player();
  const release = hold("play");
  const started = song.playSong(SONG);
  await settled();
  song.stopSong();
  await release();
  await started;
  expect(song.playing).toBe(false);
  await song.resumeSong();
  expect(song.playing).toBe(false);
});

test("a song that goes round starts again where it was, when there is a sound output", async () => {
  const { song, calls, at, outputGoes, outputComes, waiting } = await player();
  const reasons: string[] = [];
  song.onSongFailed((reason) => reasons.push(reason));
  await song.playSong(SONG, { loop: true });
  at(1.1);
  outputGoes();
  expect(reasons).toEqual(["No sound output. Connect speakers or headphones."]);
  expect(song.playing).toBe(false);
  await outputComes();
  expect(song.playing).toBe(true);
  expect(calls).toEqual(["play 0.75", "play 1.1"]);

  // Paused while it waits, it does not begin by itself.
  outputGoes();
  expect(waiting()).toBe(1);
  song.pauseSong();
  expect(waiting()).toBe(0);
  await outputComes();
  expect(song.playing).toBe(false);
  await song.resumeSong();
  expect(calls).toEqual(["play 0.75", "play 1.1", "play 1.1"]);
});

test("a song that is played once does not wait for a sound output", async () => {
  const { song, outputGoes, outputComes, waiting } = await player();
  await song.playSong(SONG);
  outputGoes();
  expect(waiting()).toBe(0);
  await outputComes();
  expect(song.playing).toBe(false);
});
