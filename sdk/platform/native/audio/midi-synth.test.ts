// The native MIDI synthesizer, over the real audio graph worker, FluidSynth
// and SoundFont, into a sound output with no device.
import { afterEach, expect, test } from "bun:test";
import { bindAudioTasks } from "../../audio-task.ts";
import { createAudioOutput, type AudioDriver } from "./output.ts";
import { nativeMidiSynthFactory } from "./midi-synth.ts";
import { nativeAudioTasks } from "./tasks.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An output that keeps the loudest sample put in it, and plays when told. */
function output() {
  let queued = 0;
  let peak = 0;
  let streams = 0;
  const driver: AudioDriver = {
    ensure() {},
    renew() {},
    open: () => ++streams,
    format() {},
    put(_stream, data) {
      queued += data.byteLength;
      for (const value of data) peak = Math.max(peak, Math.abs(value));
    },
    queued: () => queued,
    gain() {},
    readGain: () => 1,
    flush() {
      queued = 0;
    },
    close() {
      queued = 0;
      streams--;
    },
    dispose() {},
  };
  const host = createAudioOutput(driver);
  const tasks = nativeAudioTasks(host, new URL("../../../../", import.meta.url).href);
  cleanups.push(() => {
    host.dispose();
  });
  cleanups.push(() => tasks.dispose());
  cleanups.push(bindAudioTasks(tasks.create));
  return {
    tasks,
    /** The loudest sample since the last look. */
    peak() {
      const was = peak;
      peak = 0;
      return was;
    },
    streams: () => streams,
    /** Plays what is queued until `done`, as a device would. */
    async play(done: () => boolean) {
      const end = performance.now() + 20_000;
      while (!done()) {
        if (performance.now() > end) throw new Error("The synthesizer did not get there");
        queued = 0;
        host.pump();
        await Bun.sleep(2);
      }
    },
  };
}

/** Two notes a quarter apart at 120 beats a minute, then at 60. */
function song(): ArrayBuffer {
  const track = [
    [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20],
    [0x00, 0x90, 60, 100],
    [0x60, 0x80, 60, 0],
    [0x00, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40],
    [0x00, 0x90, 64, 100],
    [0x60, 0x80, 64, 0],
    [0x00, 0xff, 0x2f, 0x00],
  ].flat();
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 0x60];
  const chunk = [0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length];
  return new Uint8Array(header.concat(chunk, track)).buffer;
}

test("a note is heard, and a song moves on from where it was put", async () => {
  const out = output();
  const synth = nativeMidiSynthFactory("soundfonts/GeneralUser-GS.sf3");
  cleanups.push(() => {
    synth.dispose();
  });
  await synth.init();
  // Nothing is rendered before the first note.
  expect(out.streams()).toBe(0);
  synth.programChange(0, 0);
  synth.noteOn(0, 60, 100);
  let loudest = 0;
  await out.play(() => (loudest = Math.max(loudest, out.peak())) > 0.01);
  synth.noteOff(0, 60);

  await synth.loadMidi(null, song());
  expect(synth.playing).toBe(false);
  expect(out.streams()).toBe(0);
  await synth.play(0.25);
  expect(synth.playing).toBe(true);
  expect(synth.getPositionSec()).toBe(0.25);
  loudest = 0;
  await out.play(() => {
    loudest = Math.max(loudest, out.peak());
    return synth.getPositionSec() > 1;
  });
  expect(loudest).toBeGreaterThan(0.01);
  synth.pause();
  const at = synth.getPositionSec();
  expect(at).toBeGreaterThan(1);
  expect(out.streams()).toBe(0);
  await synth.play(at);
  expect(synth.getPositionSec()).toBe(at);
  synth.stop();
  expect(synth.playing).toBe(false);
  expect(synth.getPositionSec()).toBe(0);
}, 30_000);

test("a closed synthesizer leaves no graph behind, one still loading too", async () => {
  const out = output();
  const ready = nativeMidiSynthFactory("soundfonts/GeneralUser-GS.sf3");
  await ready.init();
  ready.noteOn(0, 60, 100);
  const loading = nativeMidiSynthFactory("soundfonts/GeneralUser-GS.sf3");
  const loaded = loading.init();
  ready.dispose();
  loading.dispose();
  expect(
    await loaded.then(
      () => "loaded",
      () => "given up",
    ),
  ).toBe("given up");
  await out.play(() => out.tasks.resources === 0);
  expect(out.streams()).toBe(0);
}, 30_000);

test("a SoundFont that is not there says so", async () => {
  output();
  const synth = nativeMidiSynthFactory("soundfonts/none.sf3");
  cleanups.push(() => {
    synth.dispose();
  });
  const error = await synth.init().then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
}, 30_000);
