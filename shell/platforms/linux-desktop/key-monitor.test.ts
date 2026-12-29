import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { createMemoryBus } from "../../../sdk/platform/native/linux/dbus/memory-bus.ts";
import type { DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { createKeyMonitor, type KeyMonitor } from "./key-monitor.ts";

const PATH = "/org/freedesktop/a11y/Manager";
const MONITOR = "org.freedesktop.a11y.KeyboardMonitor";
const CAPS = { evdev: 58, symbol: 0xffe5 };
const H = { evdev: 35, symbol: 0x68, character: 0x68 };
const F1 = { evdev: 59, symbol: 0xffbe };

let on: boolean;
let secret: boolean;
let given: string[];
let heard: string[];
let monitor: KeyMonitor;
let orca: DBusConnection;
let other: DBusConnection;
let stop: () => void;

const ask = (
  who: DBusConnection,
  member: string,
  signature = "",
  body: readonly DBusValue[] = [],
) =>
  who.call({
    destination: "org.freedesktop.a11y.Manager",
    path: PATH,
    interface: MONITOR,
    member,
    signature,
    body,
  });
/** Caps Lock for its own, and F1 with Ctrl. */
const grabs = () => ask(orca, "SetKeyGrabs", "aua(uu)", [[CAPS.symbol], [[F1.symbol, 4]]]);

function press(
  { evdev, symbol, character = 0 }: { evdev: number; symbol: number; character?: number },
  down: boolean,
  { held = 0, forReader = false } = {},
): boolean {
  const values = new Float64Array(20);
  values[0] = down ? 6 : 7;
  values[4] = character;
  values[5] = forReader ? 1 : 0;
  values[10] = symbol;
  values[11] = held;
  values[13] = evdev;
  return monitor.take({ values });
}
/** Why it was refused; nothing when it was not. */
const refusal = (asked: Promise<unknown>) => asked.then(() => "", String);
const told = async () => {
  await Promise.resolve();
  return heard.splice(0);
};

beforeEach(async () => {
  on = true;
  secret = false;
  given = [];
  heard = [];
  const bus = createMemoryBus();
  monitor = createKeyMonitor({
    isOn: () => on,
    isSecret: () => secret,
    give: (symbols) => given.push(symbols.join()),
  });
  stop = await monitor.serve(bus.connect());
  orca = bus.connect();
  other = bus.connect();
  await orca.own("org.gnome.Orca.KeyboardMonitor");
  for (const [who, listener] of [
    ["", orca],
    ["other ", other],
  ] as const)
    listener.subscribe({ interface: MONITOR, member: "KeyEvent" }, ({ body = [] }) => {
      const [up, , , , code] = body;
      heard.push(`${who}${String(Number(code))} ${up ? "up" : "down"}`);
    });
});
afterEach(() => {
  stop();
});

test("only Orca hears the keys, and only while it is on", async () => {
  expect(await refusal(ask(other, "WatchKeyboard"))).toContain("Only for the screen reader");
  await ask(orca, "WatchKeyboard");
  expect(press(H, true)).toBe(false);
  expect(press(H, false)).toBe(false);
  // Its number in xkb is 8 more. Nobody else on the bus gets it.
  expect(await told()).toEqual(["43 down", "43 up"]);
  on = false;
  expect(press(H, true)).toBe(false);
  expect(await told()).toEqual([]);
  expect(await refusal(ask(orca, "WatchKeyboard"))).toContain("Only for the screen reader");
});

test("its own key and what is pressed with it are nobody else's", async () => {
  await grabs();
  expect(given).toEqual([String(CAPS.symbol)]);
  expect(press(CAPS, true, { forReader: true })).toBe(true);
  expect(press(H, true)).toBe(true);
  expect(press(CAPS, false, { forReader: true })).toBe(true);
  // The key went down as its own, so it goes up as that.
  expect(press(H, false)).toBe(true);
  expect(await told()).toEqual(["66 down", "43 down", "66 up", "43 up"]);
  expect(press(H, true)).toBe(false);
  expect(press(F1, true)).toBe(false);
  expect(press(F1, false)).toBe(false);
  expect(press(F1, true, { held: 4 })).toBe(true);
  expect(await told()).toEqual(["67 down"]);
});

test("its own key pressed twice is the key itself", async () => {
  await grabs();
  press(CAPS, true, { forReader: true });
  press(CAPS, false, { forReader: true });
  expect(press(CAPS, true)).toBe(false);
  expect(press(H, true)).toBe(false);
  expect(press(CAPS, false)).toBe(false);
});

test("of a password it hears nothing, its own keys still", async () => {
  await ask(orca, "WatchKeyboard");
  await ask(orca, "GrabKeyboard");
  await grabs();
  secret = true;
  expect(press(H, true)).toBe(false);
  expect(press(H, false)).toBe(false);
  expect(await told()).toEqual([]);
  expect(press(CAPS, true, { forReader: true })).toBe(true);
  expect(press(H, true)).toBe(true);
  expect(await told()).toEqual(["66 down", "43 down"]);
  press(H, false);
  press(CAPS, false, { forReader: true });
  secret = false;
  // Every key is its own where it asked for that.
  expect(press(H, true)).toBe(true);
});

test("the keys are everybody's again when it goes, or is turned off", async () => {
  await ask(orca, "GrabKeyboard");
  await grabs();
  press(H, true);
  orca.disown("org.gnome.Orca.KeyboardMonitor");
  await told();
  expect(given.at(-1)).toBe("");
  // Nobody was told that it went down.
  expect(press(H, false)).toBe(true);
  expect(press(H, true)).toBe(false);

  await orca.own("org.gnome.Orca.KeyboardMonitor");
  await grabs();
  expect(given.at(-1)).toBe(String(CAPS.symbol));
  on = false;
  monitor.changed();
  expect(given.at(-1)).toBe("");
  // What did nothing here is nobody's all the same.
  expect(press(CAPS, true, { forReader: true })).toBe(true);
  expect(press(CAPS, false, { forReader: true })).toBe(true);
});
