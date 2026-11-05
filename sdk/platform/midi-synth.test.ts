import { expect, test } from "bun:test";
import { synth } from "../system/audio.ts";
import {
  bindMidiSynthFactory,
  createMidiSynthBackend,
  type MidiSynthBackend,
} from "./midi-synth.ts";

function backend(fail = false) {
  const calls: string[] = [];
  const host: MidiSynthBackend = {
    playing: false,
    async init() {
      calls.push("init");
      if (fail) throw new Error("synth failed");
    },
    noteOn(channel, note, velocity) {
      calls.push(`on:${channel}:${note}:${velocity}`);
    },
    noteOff(channel, note) {
      calls.push(`off:${channel}:${note}`);
    },
    programChange(channel, program) {
      calls.push(`program:${channel}:${program}`);
    },
    allNotesOff() {
      calls.push("off:all");
    },
    async loadMidi() {},
    async play() {},
    pause() {},
    stop() {},
    getPositionSec: () => 0,
    dispose() {
      calls.push("dispose");
    },
  };
  return { host, calls };
}

test("unbound synthesis rejects explicitly and binding receipts own one lifetime", async () => {
  await expect(synth()).rejects.toThrow("MIDI synth factory is not bound");
  const fixture = backend();
  const factory = () => fixture.host;
  const first = bindMidiSynthFactory(factory);
  expect(() => bindMidiSynthFactory(factory)).toThrow("already bound");
  first();
  const second = bindMidiSynthFactory(factory);
  try {
    first();
    expect(createMidiSynthBackend("font.sf3")).toBe(fixture.host);
  } finally {
    second();
  }
  expect(() => createMidiSynthBackend("font.sf3")).toThrow("not bound");
});

test("the public synthesizer forwards notes and abort closes its owned backend once", async () => {
  const fixture = backend();
  let soundFont = "";
  const release = bindMidiSynthFactory((url) => {
    soundFont = url;
    return fixture.host;
  });
  const controller = new AbortController();
  try {
    const player = await synth({ signal: controller.signal });
    expect(soundFont.endsWith(".sf3")).toBe(true);
    player.program(0, 24);
    player.noteOn(0, 60, 100);
    player.noteOff(0, 60);
    player.allNotesOff();
    controller.abort();
    player.close();
    expect(fixture.calls).toEqual([
      "init",
      "program:0:24",
      "on:0:60:100",
      "off:0:60",
      "off:all",
      "dispose",
    ]);
  } finally {
    release();
  }
});

test("synth initialization failure disposes the backend and preserves the rejection", async () => {
  const fixture = backend(true);
  const release = bindMidiSynthFactory(() => fixture.host);
  try {
    await expect(synth()).rejects.toThrow("synth failed");
    expect(fixture.calls).toEqual(["init", "dispose"]);
  } finally {
    release();
  }
});
