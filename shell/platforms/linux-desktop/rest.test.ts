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
/** Since when a picture is on the screens. */
let picture: number | null;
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
  picture = 0;
  rest = createRest({
    darken(on) {
      dark = on;
      done.push(on ? "off" : "on");
    },
    isLit: () => !dark,
    shownSince: () => picture,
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
  expect(rest.isDark()).toBe(false);
  pass(1);
  expect(done).toEqual(["off"]);
  expect(rest.isDark()).toBe(true);
  expect(rest.touched()).toBe(true);
  expect(rest.isDark()).toBe(false);
  expect(rest.touched()).toBe(false);
  pass(599);
  expect(done).toEqual(["off", "on"]);
});

test("a movie keeps it on, and the wait begins when that ends", () => {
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

test("a program that wants the screen on after it went off neither lights it nor stops the lock", () => {
  setPowerSettings({ screenOffSec: 60, batterySleepSec: 300 });
  battery = true;
  pass(60);
  held = true;
  pass(59);
  expect(done).toEqual(["off"]);
  pass(1);
  expect(done).toEqual(["off", "lock"]);
  // Nor does the computer sleep under it, however long.
  pass(5000);
  expect(done).toEqual(["off", "lock"]);
  // Let go, the wait for sleep begins; the lock is not asked for twice.
  held = false;
  pass(299);
  expect(done).toEqual(["off", "lock"]);
  pass(1);
  expect(done).toEqual(["off", "lock", "sleep"]);
  expect(rest.touched()).toBe(true);
  expect(done).toEqual(["off", "lock", "sleep", "on"]);
});

test("a hold that comes and goes in the dark does not put the lock off", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(70);
  held = true;
  pass(10);
  held = false;
  pass(39);
  expect(done).toEqual(["off"]);
  pass(1);
  expect(done).toEqual(["off", "lock"]);
});

test("whoever is back within the minute is not locked out", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(119);
  expect(rest.touched()).toBe(true);
  held = true;
  pass(500);
  expect(done).toEqual(["off", "on"]);
});

test("a clock that jumps over the lock's time locks at once, whatever comes first", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(60);
  at += 8 * 3600_000;
  held = true;
  rest.look();
  expect(done).toEqual(["off", "lock"]);
  held = false;
  rest.touched();
  done = [];
  pass(60);
  at += 8 * 3600_000;
  // The key that wakes it, before anything looked.
  expect(rest.touched()).toBe(true);
  expect(done).toEqual(["off", "lock", "on"]);
});

test("screens that light up by themselves do not stop the lock", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(70);
  dark = false;
  pass(50);
  expect(done).toEqual(["off", "lock"]);
});

test("a question lights the screens, and the lock comes all the same", () => {
  setPowerSettings({ screenOffSec: 60 });
  rest.light();
  pass(60);
  expect(done).toEqual(["off"]);
  pass(10);
  rest.light();
  expect(rest.isDark()).toBe(false);
  pass(49);
  // Another does not put it off.
  rest.light();
  expect(done).toEqual(["off", "on"]);
  pass(1);
  expect(done).toEqual(["off", "on", "lock"]);
});

test("a question nobody answers lets the screens go off again", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(65);
  rest.light();
  // They take a moment, and that is no other session's doing.
  dark = true;
  pass(3);
  dark = false;
  pass(56);
  expect(rest.isDark()).toBe(false);
  pass(1);
  expect(rest.isDark()).toBe(true);
  // What lights them now is spent on that, as ever.
  expect(rest.touched()).toBe(true);
});

test("whoever is there to answer is not locked out", () => {
  setPowerSettings({ screenOffSec: 60 });
  pass(70);
  rest.light();
  pass(5);
  expect(rest.touched()).toBe(false);
  pass(59);
  expect(done).toEqual(["off", "on"]);
  pass(1);
  expect(done).toEqual(["off", "on", "off"]);
});

test("a press before the picture could be read was meant for the dark", () => {
  const blind = () => [rest.isBlind("pointer"), rest.isBlind("key")];
  expect(blind()).toEqual([false, false]);
  pass(600);
  rest.light();
  // The desktop has not heard yet that the last picture is gone.
  expect(blind()).toEqual([true, true]);
  picture = null;
  at += 3000;
  // The pointer moved: that changes nothing.
  expect(rest.touched()).toBe(false);
  expect(blind()).toEqual([true, true]);
  picture = at;
  at += 999;
  expect(blind()).toEqual([true, true]);
  at += 1;
  expect(blind()).toEqual([false, false]);

  // Lit by the user, who then types a password, or clicks what is there.
  pass(600);
  picture = null;
  expect(rest.touched()).toBe(true);
  expect(blind()).toEqual([true, false]);
  picture = at;
  expect(blind()).toEqual([false, false]);
});

test("screens that never say they have a picture do not keep the presses", () => {
  pass(600);
  picture = null;
  rest.light();
  at += 4999;
  expect(rest.isBlind("pointer")).toBe(true);
  at += 1;
  expect(rest.isBlind("pointer")).toBe(false);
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
  // From when it was unplugged, however long nobody has been at it.
  battery = true;
  pass(900);
  expect(done).toEqual([]);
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
