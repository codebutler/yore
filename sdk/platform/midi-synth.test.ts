import { rejects } from "node:assert/strict";
import { fixturePromise } from "../std/testing/promise.ts";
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
    init() {
      return fixturePromise(() => {
        calls.push("init");
        if (fail) throw new Error("synth failed");
      });
    },
    noteOn(channel, note, velocity) {
      calls.push(`on:${String(channel)}:${String(note)}:${String(velocity)}`);
    },
    noteOff(channel, note) {
      calls.push(`off:${String(channel)}:${String(note)}`);
    },
    programChange(channel, program) {
      calls.push(`program:${String(channel)}:${String(program)}`);
    },
    allNotesOff() {
      calls.push("off:all");
    },
    loadMidi() {
      return fixturePromise(() => {});
    },
    play() {
      return fixturePromise(() => {});
    },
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
  await rejects(synth(), /MIDI synth factory is not bound/);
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
    await rejects(synth(), /synth failed/);
    expect(fixture.calls).toEqual(["init", "dispose"]);
  } finally {
    release();
  }
});
