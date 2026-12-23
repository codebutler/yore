import { afterAll, beforeEach, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../../../sdk/platform/storage-host.ts";
import { powerSettings, setPowerSettings } from "../../../sdk/system/power.ts";
import { createRest, type Rest } from "./rest.ts";

let kept: Map<string, string>;
const local: KeyValueStorage = {
  get: (key) => kept.get(key) ?? null,
  set: (key, value) => void kept.set(key, value),
  delete: (key) => void kept.delete(key),
  clear: () => {
    kept.clear();
  },
  entries: () => [...kept],
};
afterAll(bindStorageHost({ local, session: local, onLocalChange: () => () => {} }));

let at: number;
let dark: boolean;
let held: boolean;
let battery: boolean;
let done: string[];
let rest: Rest;

/** Lets `seconds` pass, looking each second. */
const pass = (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    at += 1000;
    rest.look();
  }
};

beforeEach(() => {
  kept = new Map();
  at = 0;
  dark = held = battery = false;
  done = [];
  rest = createRest({
    darken(on) {
      dark = on;
      done.push(on ? "off" : "on");
    },
    isLit: () => !dark,
    isHeld: () => held,
    isOnBattery: () => battery,
    lock: () => void done.push("lock"),
    doze: () => void done.push("sleep"),
    now: () => at,
  });
});

test("the screen goes off after ten minutes, and what lights it does nothing else", () => {
  pass(599);
  expect(done).toEqual([]);
  pass(1);
  expect(done).toEqual(["off"]);
  expect(rest.touched()).toBe(true);
  expect(rest.touched()).toBe(false);
  pass(599);
  expect(done).toEqual(["off", "on"]);
});

test("a film keeps it on, and the wait begins when that ends", () => {
  held = true;
  pass(3000);
  held = false;
  pass(599);
  expect(done).toEqual([]);
  pass(1);
  expect(done).toEqual(["off"]);
});

test("a screen that has been off for a minute is locked", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(119);
  expect(done).toEqual(["off"]);
  pass(1);
  expect(done).toEqual(["off", "lock"]);
});

test("never is never", () => {
  setPowerSettings({ screenOffSec: null });
  battery = true;
  pass(5000);
  expect(done).toEqual([]);
});

test("on its battery the computer goes to sleep when the user said so, on power it stays up", () => {
  setPowerSettings({ screenOffSec: null, batterySleepSec: 900 });
  pass(1000);
  expect(done).toEqual([]);
  battery = true;
  pass(1);
  expect(done).toEqual(["sleep"]);
  // A program stood against it: again in a minute, not every second.
  pass(59);
  expect(done).toEqual(["sleep"]);
  pass(1);
  expect(done).toEqual(["sleep", "sleep"]);
});

test("another session at the screens is not this one's to turn off", () => {
  setPowerSettings({ batterySleepSec: 60 });
  battery = true;
  dark = true;
  pass(2000);
  expect(done).toEqual([]);
  dark = false;
  pass(59);
  expect(done).toEqual([]);
});

test("a setting nobody wrote, or wrote badly, is the usual one", () => {
  kept.set("yore.power", '{"screenOffSec":"soon","batterySleepSec":0}');
  expect(powerSettings()).toEqual({ screenOffSec: 600, batterySleepSec: null });
  kept.set("yore.power", "{");
  expect(powerSettings()).toEqual({ screenOffSec: 600, batterySleepSec: null });
});
