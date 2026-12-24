import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { createMemoryBus } from "../../../sdk/platform/native/linux/dbus/memory-bus.ts";
import { list, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import { setShortcutProgram, shortcutPrograms } from "../../../sdk/system/program-shortcuts.ts";
import {
  createGlobalShortcuts,
  type GlobalShortcuts,
  type ShortcutQuestion,
} from "./global-shortcuts.ts";
import { createProgramQuestions } from "./program-questions.ts";
import { chordOf, chordOfTrigger, whyNot } from "./shortcut-chords.ts";

const PATH = "/org/freedesktop/portal/desktop";
const PORTAL = "org.freedesktop.impl.portal.GlobalShortcuts";
const [SHIFT, ALT, CTRL, META] = [1, 2, 4, 8];
/** A key: SDL's number of its place, and of what it types. */
const M = { scan: 16, code: "m".charCodeAt(0), evdev: 50 };
const CONTROL = { scan: 224, code: 0x400000e0, evdev: 29, location: 1 };

function event(
  kind: number,
  key: { scan: number; code: number; evdev: number; location?: number },
  held = 0,
  repeat = false,
) {
  const values = new Float64Array(20);
  values.set([kind, 1000]);
  values[6] = key.code;
  values[7] = key.scan;
  values[8] = held;
  values[9] = repeat ? 1 : 0;
  values[13] = key.evdev;
  values[14] = key.location ?? 0;
  return { values };
}

let shortcuts: GlobalShortcuts;
let portal: DBusConnection;
let stranger: DBusConnection;
let heard: string[];
let overheard: string[];
let asked: ShortcutQuestion[];
let locked: boolean;
let secret: boolean;
let answer: (question: ShortcutQuestion) => ShortcutQuestion["shortcuts"] | null;
let dispose = () => {};
let releaseStorage = () => {};

beforeEach(async () => {
  releaseStorage = bindTestStorage(new Map());
  heard = [];
  overheard = [];
  asked = [];
  locked = secret = false;
  answer = ({ shortcuts: given }) => given;
  const all = createMemoryBus();
  const desktop = all.connect();
  portal = all.connect();
  await desktop.own("yore");
  await portal.own("org.freedesktop.portal.Desktop");
  stranger = all.connect();
  stranger.subscribe({ path: PATH, interface: PORTAL }, ({ member = "" }) => {
    overheard.push(member);
  });
  shortcuts = createGlobalShortcuts({
    nameOf: (app) => app || "Another program",
    mayAsk: () => !locked,
    questions: createProgramQuestions({
      saved: { never: () => Promise.resolve(false), refuse: () => Promise.resolve() },
    }),
    isSecret: () => secret,
    ask(question) {
      asked.push(question);
      return Promise.resolve(answer(question));
    },
    keyTaken() {},
    activationToken: () => "token",
  });
  const served = shortcuts.portal(desktop);
  const stop = desktop.serve(PATH, served.interfaces);
  dispose = () => {
    served.dispose();
    stop();
  };
  portal.subscribe({ path: PATH, interface: PORTAL }, ({ member = "", body = [] }) => {
    heard.push(`${member} ${text(body[0])} ${typeof body[1] === "string" ? body[1] : ""}`.trim());
  });
});
afterEach(() => {
  dispose();
  releaseStorage();
});

const ask = (member: string, signature: string, body: readonly DBusValue[], from = portal) =>
  from.call({ destination: "yore", path: PATH, interface: PORTAL, member, signature, body });

/** Binds `wanted`, each a name and the keys it would like. */
async function bind(app: string, session: string, wanted: Readonly<Record<string, string>>) {
  await ask("CreateSession", "oosa{sv}", ["/request/a", session, app, new Map()]);
  const [status, results] = await ask("BindShortcuts", "ooa(sa{sv})sa{sv}", [
    "/request/b",
    session,
    Object.entries(wanted).map(([id, keys]) => [
      id,
      new Map([
        ["description", new Variant("s", `Does ${id}`)],
        ["preferred_trigger", new Variant("s", keys)],
      ]),
    ]),
    "",
    new Map(),
  ]);
  return {
    status,
    given: list(properties(results)["shortcuts"]).map((each) => {
      const [id, about] = list(each);
      return `${text(id)}: ${text(properties(about)["trigger_description"])}`;
    }),
  };
}

test("a program hears the keys it was given, and no others", async () => {
  expect(await bind("talk", "/s/1", { mute: "CTRL+SHIFT+m" })).toEqual({
    status: 0,
    given: ["mute: Ctrl+Shift+M"],
  });
  expect(asked[0]?.name).toBe("talk");
  // The modifiers are everybody's.
  expect(shortcuts.take(event(6, CONTROL, CTRL))).toBe(false);
  expect(shortcuts.take(event(6, M, CTRL))).toBe(false);
  expect(shortcuts.take(event(6, M, CTRL | SHIFT))).toBe(true);
  expect(shortcuts.take(event(8, M))).toBe(true);
  expect(shortcuts.take(event(6, M, CTRL | SHIFT, true))).toBe(true);
  // The end of a press is told, whatever is held by then.
  expect(shortcuts.take(event(7, M))).toBe(true);
  expect(shortcuts.take(event(7, M))).toBe(false);
  await Promise.resolve();
  expect(heard).toEqual(["Activated /s/1 mute", "Deactivated /s/1 mute"]);
});

test("it is asked once, and again only for what is new", async () => {
  await bind("talk", "/s/1", { mute: "CTRL+ALT+m" });
  await bind("talk", "/s/2", { mute: "CTRL+ALT+n" });
  expect(asked.length).toBe(1);
  expect(await bind("talk", "/s/3", { mute: "", deafen: "CTRL+ALT+d" })).toEqual({
    status: 0,
    given: ["mute: Ctrl+Alt+M", "deafen: Ctrl+Alt+D"],
  });
  expect(asked[1]?.shortcuts.map(({ id }) => id)).toEqual(["deafen"]);
  setShortcutProgram({ app: "talk", name: "talk", shortcuts: [] });
  expect(shortcuts.take(event(6, M, CTRL | ALT))).toBe(false);
});

test("only the portal asks for a program and hears of its keys", async () => {
  expect(
    ask("CreateSession", "oosa{sv}", ["/request/a", "/s/2", "talk", new Map()], stranger),
  ).rejects.toThrow("Only the portal");
  await bind("talk", "/s/1", { mute: "CTRL+ALT+m" });
  expect(await ask("ListShortcuts", "oo", ["/request/c", "/s/1"], stranger)).toEqual([
    2,
    new Map(),
  ]);
  shortcuts.take(event(6, M, CTRL | ALT));
  shortcuts.take(event(7, M));
  setShortcutProgram({ app: "talk", name: "talk", shortcuts: [] });
  await Promise.resolve();
  expect(heard.length).toBeGreaterThan(1);
  expect(overheard).toEqual([]);
});

test("nobody is asked on a locked screen, and nothing told while a password is typed", async () => {
  locked = true;
  expect((await bind("talk", "/s/1", { mute: "LOGO+m" })).status).toBe(1);
  expect(asked).toEqual([]);
  locked = false;
  // The same session may ask then.
  await bind("talk", "/s/1", { mute: "LOGO+m" });
  expect(asked).toHaveLength(1);
  secret = true;
  expect(shortcuts.take(event(6, M, META))).toBe(false);
  secret = false;
  answer = () => null;
  expect((await bind("other", "/s/3", { spy: "CTRL+ALT+x" })).status).toBe(1);
  expect(shortcutPrograms().map(({ app }) => app)).toEqual(["talk"]);
});

test("keys of the desktop's and of another program's are not offered", async () => {
  await bind("talk", "/s/1", { mute: "CTRL+ALT+m" });
  await bind("music", "/s/2", { play: "CTRL+ALT+m", lock: "LOGO+l", close: "CTRL+w" });
  const [, question] = asked;
  expect(question?.shortcuts.map(({ keys }) => keys)).toEqual(["", "", ""]);
  expect(question?.whyNot("ctrl+alt+m")).toContain("talk");
  expect(question?.whyNot("ctrl+alt+shift+m")).toBeNull();
});

test("the keys chosen in the question do nothing else", async () => {
  await bind("talk", "/s/1", { mute: "CTRL+ALT+m" });
  let picked = "";
  answer = () => null;
  await bind("music", "/s/2", { play: "" });
  void asked[1]?.next(new AbortController().signal).then((keys) => {
    picked = keys;
  });
  expect(shortcuts.take(event(6, M, CTRL | ALT))).toBe(true);
  await Promise.resolve();
  expect(picked).toBe("ctrl+alt+m");
  expect(heard).toEqual([]);
});

test("keys are read the same from a press and from a program's wish", () => {
  expect(chordOf(event(6, M, META | SHIFT).values)).toBe("meta+shift+m");
  expect(chordOfTrigger("SHIFT+LOGO+M")).toBe("meta+shift+m");
  const one = { scan: 30, code: "!".charCodeAt(0), evdev: 2 };
  expect(chordOf(event(6, one, CTRL | SHIFT).values)).toBe("ctrl+shift+1");
  expect(chordOfTrigger("CTRL+Page_Up")).toBe("ctrl+pageup");
  expect(chordOfTrigger("HYPER+a")).toBe("");
  expect(chordOfTrigger("CTRL+XF86Back")).toBe("");
  expect(whyNot("f13")).toBeNull();
  for (const keys of ["m", "shift+m", "f5", "ctrl+c", "ctrl+alt+f3", "alt+tab"])
    expect(whyNot(keys)).not.toBeNull();
});
