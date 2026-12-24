import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { EisDevices, EisEvent } from "../../../sdk/platform/native/linux/eis.ts";
import { createMemoryBus } from "../../../sdk/platform/native/linux/dbus/memory-bus.ts";
import { properties } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { PortalCast } from "./capture-portal.ts";
import type { Share } from "./capture.ts";
import { createPortalSessions } from "./portal-session.ts";
import { createProgramQuestions } from "./program-questions.ts";
import { createProgramControl, type ProgramControl } from "./remote-portal.ts";
import type { Shown } from "./visit-question.ts";
import { createProgramGate, createVisitorGate, type VisitorGate } from "./visitor-gate.ts";

const PATH = "/org/freedesktop/portal/desktop";
const PORTAL = "org.freedesktop.impl.portal.RemoteDesktop";
const [A, Q, SHIFT, CONTROL, HOME] = [30, 16, 42, 29, 102];
const [LOWER_A, UPPER_A, AE] = [0x61, 0x41, 0xe4];

let away: boolean;
let dark: boolean;
let darkChanged: () => void;
let visited: boolean;
let gate: VisitorGate;
let control: ProgramControl;
let portal: DBusConnection;
let stranger: DBusConnection;
let asked: Shown[];
let answer: VisitAnswer;
let answers: () => Promise<VisitAnswer>;
let saved: Map<string, "always" | "never">;
let savedChanged: () => void;
let tray: string[];
let told: string[];
let closed: string[];
let sees: boolean;
let sharedAgain: (string | undefined)[];
let shownId: string;
let devicesChanged: () => void;
let layout: number;
/** What programs with a connection of their own were told, and do with it. */
let connected: {
  readonly told: EisDevices[];
  readonly does: (event: EisEvent) => void;
  readonly hangUp: () => void;
  closed: boolean;
}[];
let dispose: () => void;

const share: Share = {
  id: "screen:A",
  node: 7,
  kind: "screen",
  area: { left: 800, top: 0, width: 400, height: 300 },
  place: () => ({ left: 800, top: 0, width: 400, height: 300 }),
  stop() {},
};
const cast: PortalCast = {
  wants: () => sees,
  start(_session, { again }) {
    sharedAgain.push(again);
    const shown = { ...share, id: shownId };
    return Promise.resolve({ share: shown, streams: new Variant("a(ua{sv})", [[7, new Map()]]) });
  },
};

beforeEach(async () => {
  away = dark = visited = sees = false;
  answer = "once";
  answers = () => Promise.resolve(answer);
  asked = [];
  saved = new Map();
  tray = [];
  told = [];
  closed = [];
  sharedAgain = [];
  shownId = "screen:A";
  layout = 0;
  connected = [];
  gate = createVisitorGate({ away: () => away });
  const programs = createProgramGate(gate, () => dark);
  darkChanged = programs.changed;
  const all = createMemoryBus();
  const desktop = all.connect();
  portal = all.connect();
  stranger = all.connect();
  await desktop.own("yore");
  await portal.own("org.freedesktop.portal.Desktop");
  control = createProgramControl({
    gate: programs,
    keyboard: {
      // Shift types a capital, and there is no key for any other sign.
      types: (evdev, held) => ({
        text: evdev === A ? (held.includes(SHIFT) ? "A" : "a") : evdev === Q ? "q" : "",
        shift: held.includes(SHIFT),
        alt: false,
        ctrl: held.includes(CONTROL),
        meta: false,
      }),
      place: (symbol) => ({
        evdev: symbol === LOWER_A || symbol === UPPER_A ? A : 0,
        shift: symbol === UPPER_A,
        altGr: false,
        text: symbol === AE ? "ä" : "",
      }),
      keymap: () => "xkb_keymap {}",
      layout: () => layout,
    },
    onDevicesChange(listener) {
      devicesChanged = listener;
      return () => {};
    },
    openEis(devices, does, hangUp) {
      const connection = { told: [devices], does, hangUp, closed: false };
      connected.push(connection);
      return {
        file: 40,
        say: (changed) => void connection.told.push(changed),
        close() {
          connection.closed = true;
        },
      };
    },
    screens: () => [
      { left: 0, top: 0, width: 800, height: 600 },
      { left: 800, top: 0, width: 400, height: 300 },
    ],
    pointer: () => ({ x: 100, y: 100 }),
    wake() {},
    nameOf: (app) => app || "Another program",
    visited: () => visited,
    ask(question) {
      asked.push(question);
      return { answer: answers(), gone: Promise.resolve() };
    },
    questions: createProgramQuestions({
      saved: { never: () => Promise.resolve(false), refuse: () => Promise.resolve() },
    }),
    saved: {
      get: (digest) => Promise.resolve(saved.get(digest) ?? null),
      allow(digest, _name, instead) {
        if (instead !== null) saved.delete(instead);
        saved.set(digest, "always");
        return Promise.resolve();
      },
      onChange(listener) {
        savedChanged = listener;
        return () => {};
      },
    },
    tray: {
      add: ({ id }) => void tray.push(id),
      remove: (id) => void tray.push(`no ${id}`),
    },
    notify: (text) => void told.push(text),
    keyTaken() {},
  });
  const sessions = createPortalSessions(desktop);
  const stop = desktop.serve(PATH, control.portal(desktop, { sessions, cast }));
  portal.subscribe(
    { interface: "org.freedesktop.impl.portal.Session", member: "Closed" },
    ({ path = "" }) => void closed.push(path),
  );
  dispose = () => {
    sessions.dispose();
    stop();
    control.dispose();
  };
});
afterEach(() => {
  dispose();
});

const call = (
  member: string,
  signature: string,
  body: readonly DBusValue[],
  from: DBusConnection = portal,
) => from.call({ destination: "yore", path: PATH, interface: PORTAL, member, signature, body });

/** Has a program ask for the desktop. */
async function begin(app: string, session: string, wishes: Record<string, Variant> = {}) {
  await call("CreateSession", "oosa{sv}", ["/r/1", session, app, new Map()]);
  await call("SelectDevices", "oosa{sv}", ["/r/2", session, app, new Map(Object.entries(wishes))]);
  const [status, results] = await call("Start", "oossa{sv}", ["/r/3", session, app, "", new Map()]);
  return { status, results: properties(results) };
}
const does = (member: string, signature: string, ...args: DBusValue[]) =>
  call(member, `oa{sv}${signature}`, ["/s", new Map(), ...args]);

const NAMES: Record<number, string> = {
  2: "to",
  3: "press",
  4: "release",
  5: "wheel",
  6: "down",
  7: "up",
  8: "text",
  39: "finger",
};
/** What the desktop hears of it. */
const heard = () =>
  Array.from(control.visitor.events(), (event) => {
    if (!event) return "taken back";
    const [kind = 0, , x, y, which, , , , held] = event.values;
    const name = NAMES[kind] ?? String(kind);
    if (kind === 8) return `${name} ${event.text}`;
    if (kind === 6 || kind === 7) return `${name} ${String(event.values[13])} ${String(held)}`;
    if (kind === 5) return `${name} ${String(event.values[10])},${String(event.values[11])}`;
    if (kind === 3 || kind === 4) return `${name} ${String(which)}`;
    return `${name} ${String(x)},${String(y)}`;
  });

/** Why it was refused; nothing when it was not. */
const refusal = (asked: Promise<unknown>) => asked.then(() => "", String);

test("a program uses the desktop once the user allows it, while the icon stands", async () => {
  expect(await refusal(does("NotifyPointerMotion", "dd", 1, 1))).not.toBe("");
  expect((await begin("helper", "/s")).status).toBe(0);
  expect(asked[0]?.message).toContain("Allow helper to control this computer?");
  // It did not ask to come back: nothing is remembered.
  expect(asked[0]?.lasting).toEqual({ always: false, block: false });
  expect(tray).toEqual(["program-control"]);
  await does("NotifyPointerMotion", "dd", 10, -20);
  await does("NotifyPointerButton", "iu", 0x110, 1);
  await does("NotifyPointerButton", "iu", 0x110, 0);
  await does("NotifyPointerAxisDiscrete", "ui", 0, 2);
  expect(heard()).toEqual(["to 110,80", "press 1", "release 1", "wheel 0,-2"]);
  await portal.call({
    destination: "yore",
    path: "/s",
    interface: "org.freedesktop.impl.portal.Session",
    member: "Close",
  });
  expect(tray.at(-1)).toBe("no program-control");
  expect(await refusal(does("NotifyPointerMotion", "dd", 1, 1))).not.toBe("");
});

test("a no is a no, and only the portal can ask", async () => {
  answer = "deny";
  expect((await begin("helper", "/s")).status).toBe(1);
  expect(tray).toEqual([]);
  expect(
    await refusal(call("CreateSession", "oosa{sv}", ["/r/9", "/t", "helper", new Map()], stranger)),
  ).toContain("Only the portal");
  answer = "once";
  await begin("other", "/u");
  expect(
    await refusal(call("NotifyPointerMotion", "oa{sv}dd", ["/u", new Map(), 1, 1], stranger)),
  ).not.toBe("");
});

test("one that is refused again and again is refused unasked", async () => {
  answer = "deny";
  for (let turn = 0; turn < 5; turn++)
    expect((await begin("helper", `/s${String(turn)}`)).status).toBe(1);
  expect(asked.map(({ neverAgain }) => neverAgain !== undefined)).toEqual([false, true, true]);
});

test("the lock ends it, and a password question makes it wait", async () => {
  await begin("helper", "/s");
  const letGo = gate.keepPrivate();
  await does("NotifyKeyboardKeycode", "iu", A, 1);
  expect(heard()).toEqual([]);
  letGo(Promise.resolve());
  await Promise.resolve();
  await Promise.resolve();
  expect(closed).toEqual([]);
  away = true;
  gate.changed();
  expect(heard()).toEqual([]);
  expect(tray.at(-1)).toBe("no program-control");
  await Promise.resolve();
  expect(closed).toEqual(["/s"]);
  // Nobody is asked over a locked screen, nor while a visitor would answer.
  expect((await begin("helper", "/t")).status).toBe(1);
  away = false;
  visited = true;
  expect((await begin("helper", "/u")).status).toBe(1);
  expect(asked).toHaveLength(1);
});

test("the dark ends it, and none begins there, while someone who looks from afar stays", async () => {
  const visits: string[] = [];
  gate.onChange((visiting) => void visits.push(visiting));
  await begin("helper", "/s");
  // (Its question kept them away for a moment.)
  visits.length = 0;
  dark = true;
  darkChanged();
  expect(tray.at(-1)).toBe("no program-control");
  await Promise.resolve();
  expect(closed).toEqual(["/s"]);
  expect((await begin("helper", "/t")).status).toBe(1);
  expect(asked).toHaveLength(1);
  expect(visits).not.toContain("no");
  expect(gate.visiting()).not.toBe("no");
  dark = false;
  darkChanged();
  expect((await begin("helper", "/u")).status).toBe(0);
});

test("what the user does lets go of what the program holds, and ends nothing", async () => {
  await begin("helper", "/s");
  await does("NotifyKeyboardKeycode", "iu", SHIFT, 1);
  await does("NotifyPointerButton", "iu", 0x110, 1);
  heard();
  const press = new Float64Array(20);
  press[0] = 6;
  control.visitor.here({ values: press });
  expect(heard()).toEqual([`up ${String(SHIFT)} 0`, "taken back"]);
  await does("NotifyPointerMotion", "dd", 1, 0);
  // The button is not down again with the next move.
  expect(heard()).toEqual(["to 101,100"]);
});

test("Ctrl+Alt+Home ends it", async () => {
  await begin("helper", "/s");
  const key = (kind: number) => {
    const values = new Float64Array(20);
    values[0] = kind;
    values[6] = 0x4000004a;
    values[7] = 74;
    values[8] = 2 | 4;
    values[13] = HOME;
    return { values };
  };
  expect(control.take(key(6))).toBe(true);
  expect(control.take(key(7))).toBe(true);
  await Promise.resolve();
  expect(closed).toEqual(["/s"]);
  // With nobody to end the keys are whoever's they are.
  expect(control.take(key(6))).toBe(false);
});

test("signs go to the key that has them, and are written where none has", async () => {
  await begin("helper", "/s");
  await does("NotifyKeyboardKeysym", "iu", UPPER_A, 1);
  await does("NotifyKeyboardKeysym", "iu", UPPER_A, 0);
  await does("NotifyKeyboardKeysym", "iu", AE, 1);
  expect(heard()).toEqual([
    `down ${String(SHIFT)} 1`,
    `down ${String(A)} 1`,
    "text A",
    `up ${String(SHIFT)} 0`,
    `up ${String(A)} 0`,
    "text ä",
  ]);
});

test("places are those of the stream they are in", async () => {
  sees = true;
  const { results } = await begin("helper", "/s");
  expect(results["streams"]).toEqual([[7, new Map()]]);
  await does("NotifyPointerMotionAbsolute", "udd", 7, 20, 30);
  await does("NotifyPointerMotionAbsolute", "udd", 8, 20, 30);
  await does("NotifyTouchDown", "uudd", 7, 0, 999, 10);
  expect(heard()).toEqual(["to 820,30", "finger 1199,10"]);
});

test("what is no number stops at the door, and a huge one is no farther than an edge", async () => {
  sees = true;
  await begin("helper", "/s");
  for (const none of [Number.NaN, -Number.NaN]) {
    expect(await refusal(does("NotifyPointerMotion", "dd", none, 0))).toContain("no number");
    expect(await refusal(does("NotifyPointerAxis", "dd", 0, none))).toContain("no number");
    expect(await refusal(does("NotifyPointerMotionAbsolute", "udd", 7, none, 1))).not.toBe("");
    expect(await refusal(does("NotifyTouchDown", "uudd", 7, 0, 1, none))).not.toBe("");
  }
  expect(heard()).toEqual([]);
  expect(tray).toEqual(["program-control"]);
  await does("NotifyPointerMotion", "dd", 1e308, 0);
  await does("NotifyPointerMotion", "dd", 1e308, 0);
  await does("NotifyPointerMotion", "dd", Number.NEGATIVE_INFINITY, 0);
  await does("NotifyPointerMotionAbsolute", "udd", 7, Number.POSITIVE_INFINITY, 1);
  await does("NotifyPointerAxis", "dd", 0, Number.POSITIVE_INFINITY);
  await does("NotifyPointerAxisDiscrete", "ui", 0, 2 ** 31 - 1);
  await does("NotifyTouchDown", "uudd", 7, 0, 1e308, Number.NEGATIVE_INFINITY);
  expect(heard()).toEqual([
    "to 1199,100",
    "to 0,100",
    "to 1199,1",
    "wheel 0,-6250",
    "wheel 0,-100",
    "finger 1199,0",
  ]);
});

const connect = () => call("ConnectToEIS", "osa{sv}", ["/s", "helper", new Map()]);

test("a program's own connection is the same program at the same gate", async () => {
  expect(await refusal(connect())).not.toBe("");
  await begin("helper", "/s", { types: new Variant("u", 3) });
  expect(await connect()).toEqual([40]);
  const [own] = connected;
  if (!own) throw new Error("no connection");
  expect(own.told).toEqual([
    {
      allowed: 3,
      on: true,
      screens: [
        { x: 0, y: 0, width: 800, height: 600 },
        { x: 800, y: 0, width: 400, height: 300 },
      ],
      keymap: "xkb_keymap {}",
      layout: 0,
    },
  ]);
  own.does({ type: "move", x: 10, y: -20 });
  own.does({ type: "moveTo", x: 820, y: 30 });
  own.does({ type: "button", number: 0x110, down: true });
  own.does({ type: "button", number: 0x110, down: false });
  own.does({ type: "wheel", x: 0, y: 1.5 });
  own.does({ type: "key", number: A, down: true });
  own.does({ type: "key", number: A, down: false });
  own.does({ type: "finger", number: 4_000_000_000, at: { x: 5, y: 6 } });
  own.does({ type: "finger", number: 4_000_000_000, at: null });
  own.does({ type: "move", x: Number.NaN, y: 0 });
  own.does({ type: "scroll", x: 0, y: Number.POSITIVE_INFINITY });
  expect(heard()).toEqual([
    "to 110,80",
    "to 820,30",
    "press 1",
    "release 1",
    "wheel 0,-1.5",
    `down ${String(A)} 0`,
    "text a",
    `up ${String(A)} 0`,
    "finger 5,6",
    "finger 5,6",
    "wheel 0,-6250",
  ]);
  // One way or the other, and one connection.
  expect(await refusal(does("NotifyPointerMotion", "dd", 1, 1))).toContain("of its own");
  expect(await refusal(connect())).toContain("already");
  // It hears of another layout once, and of nothing that is as it was.
  devicesChanged();
  layout = 1;
  devicesChanged();
  devicesChanged();
  expect(own.told.map((each) => each.layout)).toEqual([0, 1]);
  // It has nothing while a password is asked for, and does nothing.
  const letGo = gate.keepPrivate();
  own.does({ type: "key", number: A, down: true });
  letGo(Promise.resolve());
  await Promise.resolve();
  await Promise.resolve();
  expect(own.told.slice(2).map(({ on }) => on)).toEqual([false, true]);
  expect(heard()).toEqual([]);
  away = true;
  gate.changed();
  expect(own.closed).toBe(true);
  own.does({ type: "move", x: 1, y: 1 });
  expect(heard()).toEqual([]);
});

test("what a program holds goes up with its devices, after all it did before", async () => {
  await begin("helper", "/s", { types: new Variant("u", 7) });
  await connect();
  const [own] = connected;
  if (!own) throw new Error("no connection");
  own.does({ type: "key", number: Q, down: true });
  own.does({ type: "key", number: Q, down: false });
  own.does({ type: "key", number: CONTROL, down: true });
  own.does({ type: "key", number: A, down: true });
  own.does({ type: "button", number: 0x110, down: true });
  own.does({ type: "finger", number: 7, at: { x: 5, y: 6 } });
  own.does({ type: "letGo" });
  const all = heard();
  expect(all.slice(0, 3)).toEqual([`down ${String(Q)} 0`, "text q", `up ${String(Q)} 0`]);
  expect(all.slice(-4)).toEqual([
    `up ${String(A)} 0`,
    `up ${String(CONTROL)} 0`,
    "finger 5,6",
    "taken back",
  ]);
  // The next key is itself alone, and the finger of that number a new one.
  own.does({ type: "key", number: Q, down: true });
  own.does({ type: "finger", number: 7, at: null });
  expect(heard()).toEqual([`down ${String(Q)} 0`, "text q"]);
});

test("a program that hangs up has ended", async () => {
  await begin("helper", "/s");
  await connect();
  connected[0]?.hangUp();
  await Promise.resolve();
  expect(closed).toEqual(["/s"]);
  expect(tray.at(-1)).toBe("no program-control");
});

test("a window is asked about again: another may have its number now", async () => {
  sees = true;
  answer = "always";
  shownId = "window:7";
  const lasting = { persist_mode: new Variant("u", 2) };
  const { results } = await begin("helper", "/s", lasting);
  const [maker, form, held] = results["restore_data"] as [string, number, Variant];
  const [secret, devices, seen] = held.value as [string, number, string];
  expect(seen).toBe("");
  const close = (path: string) =>
    portal.call({
      destination: "yore",
      path,
      interface: "org.freedesktop.impl.portal.Session",
      member: "Close",
    });
  await close("/s");
  // As it was given, and as if a number had been kept.
  for (const [at, was] of ["", "window:7"].entries()) {
    const data = new Variant("(suv)", [maker, form, new Variant("(sus)", [secret, devices, was])]);
    const path = `/again${String(at)}`;
    await begin("helper", path, { ...lasting, restore_data: data });
    expect(asked).toHaveLength(at + 2);
    await close(path);
  }
  expect(held.signature).toBe("(sus)");
  expect(sharedAgain).toEqual([undefined, undefined, undefined]);
  // It is one program still, and one line in Settings.
  expect(saved.size).toBe(1);
});

test("without the portal nobody uses the desktop", async () => {
  await begin("helper", "/s");
  portal.disown("org.freedesktop.portal.Desktop");
  await Promise.resolve();
  expect(tray.at(-1)).toBe("no program-control");
});

test("a question nobody answers can be taken away from afar", async () => {
  const waiting = new Promise<VisitAnswer>(() => {});
  answers = () => waiting;
  const begun = begin("helper", "/s");
  while (gate.waitsFor() === null) await Bun.sleep(0);
  expect(gate.cancel(gate.waitsFor() ?? 0)).toBe(true);
  expect((await begun).status).toBe(1);
  expect(tray).toEqual([]);
});

test("Always is offered to one that asks for it, and holds for what was allowed", async () => {
  sees = true;
  answer = "always";
  const lasting = { types: new Variant("u", 3), persist_mode: new Variant("u", 2) };
  const { results } = await begin("helper", "/s", lasting);
  expect(asked[0]?.lasting?.always).toBe(true);
  const [maker, form, held] = results["restore_data"] as [string, number, Variant];
  const again = { ...lasting, restore_data: new Variant("(suv)", [maker, form, held]) };
  const end = (path: string) =>
    portal.call({
      destination: "yore",
      path,
      interface: "org.freedesktop.impl.portal.Session",
      member: "Close",
    });
  await end("/s");
  expect((await begin("helper", "/t", again)).status).toBe(0);
  expect(asked).toHaveLength(1);
  expect(sharedAgain).toEqual([undefined, "screen:A"]);
  expect(told).toEqual(["helper is controlling this computer. Press Ctrl+Alt+Home to stop."]);
  await end("/t");
  // More than that, or without a name, and the user is asked.
  answer = "deny";
  await begin("helper", "/u", { ...again, types: new Variant("u", 7) });
  await begin("", "/v", again);
  expect(asked).toHaveLength(3);
  // Taken back in Settings: asked again, or never let in.
  for (const digest of saved.keys()) saved.set(digest, "never");
  expect((await begin("helper", "/w", again)).status).toBe(1);
  expect(asked).toHaveLength(3);
  saved.clear();
  await begin("helper", "/x", again);
  expect(asked).toHaveLength(4);
});

test("what a program brings back is good only as it was given", async () => {
  answer = "always";
  const lasting = { types: new Variant("u", 2), persist_mode: new Variant("u", 2) };
  const { results } = await begin("helper", "/s", lasting);
  const [maker, form, held] = results["restore_data"] as [string, number, Variant];
  const [secret, , seen] = held.value as [string, number, string];
  await portal.call({
    destination: "yore",
    path: "/s",
    interface: "org.freedesktop.impl.portal.Session",
    member: "Close",
  });
  // The program's settings say now that it was the keyboard too, and a screen.
  answer = "deny";
  for (const [at, [devices, screen]] of [[7, seen] as const, [2, "screen:A"] as const].entries()) {
    const widened = new Variant("(sus)", [secret, devices, screen]);
    const { status } = await begin("helper", `/again${String(at)}`, {
      ...lasting,
      types: new Variant("u", devices),
      restore_data: new Variant("(suv)", [maker, form, widened]),
    });
    expect(status).toBe(1);
  }
  expect(asked).toHaveLength(3);
});

test("Never in Settings ends the one that uses the desktop now", async () => {
  answer = "always";
  await begin("helper", "/s", { persist_mode: new Variant("u", 2) });
  savedChanged();
  await Bun.sleep(0);
  expect(closed).toEqual([]);
  for (const digest of saved.keys()) saved.set(digest, "never");
  savedChanged();
  await Bun.sleep(0);
  expect(closed).toEqual(["/s"]);
  expect(tray.at(-1)).toBe("no program-control");
});
