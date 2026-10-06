import { expect, test } from "bun:test";
import { EngineBusyError, acquireSlot, releaseSlot } from "./emscripten-slot.ts";
import { claimEngineSlot, engineLabel } from "./engine-slots.ts";

test("a slot engine claims the emscripten slot until it releases it", () => {
  const doom = claimEngineSlot("doom");
  expect(() => claimEngineSlot("classicube")).toThrow(EngineBusyError);
  expect(() => acquireSlot("scummvm", "ScummVM")).toThrow("DOOM is already running");
  doom.release();
  doom.release(); // idempotent
  const cube = claimEngineSlot("classicube");
  cube.release();
});

test("two surfaces of one slot kind are two engines", () => {
  const first = claimEngineSlot("doom");
  try {
    expect(() => claimEngineSlot("doom")).toThrow(EngineBusyError);
  } finally {
    first.release();
  }
});

test("an app-held engine refuses a slot kind, and other kinds share nothing", () => {
  acquireSlot("tic80", "TIC-80");
  try {
    let error: unknown;
    try {
      claimEngineSlot("doom");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EngineBusyError);
    expect((error as EngineBusyError).holderLabel).toBe("TIC-80");
    claimEngineSlot("tuxracer").release();
    claimEngineSlot("gecko").release();
  } finally {
    releaseSlot("tic80");
  }
  expect(engineLabel("tuxracer")).toBe("Tux Racer");
});
