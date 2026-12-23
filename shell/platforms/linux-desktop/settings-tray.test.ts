import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Color } from "../../../sdk/gui/toolkit.ts";
import { menuRows } from "../../../sdk/gui/internal/menu-tree.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindSystemSoundHost, type SoundDevices } from "../../../sdk/platform/system-sound.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { keyboardInUse, publishKeyboard } from "../../../sdk/system/input.ts";
import { noticeSettings, setNoticeSettings } from "../../../sdk/system/notices.ts";
import { iconById } from "../../../sdk/system/tray/internal/model.ts";
import {
  layoutLetters,
  showLayout,
  showListening,
  showQuiet,
  showWatching,
  together,
} from "./settings-tray.ts";

installAppRuntimeFixture(beforeAll, afterAll);

let ended: AbortController;
let release: () => void;
const heard = new Set<(change: { key: string | null; origin: "external" }) => void>();
const changed = () => {
  for (const listener of heard) listener({ key: null, origin: "external" });
};
beforeEach(() => {
  ended = new AbortController();
  const data = new Map<string, string>();
  const local = {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => void data.set(key, value),
    delete: (key: string) => void data.delete(key),
    clear: () => {
      data.clear();
    },
    entries: () => [...data],
  };
  release = bindStorageHost({
    local,
    session: local,
    onLocalChange(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
  });
});
afterEach(() => {
  ended.abort();
  release();
});
const look = (id: string) => iconById(id)?.spec.get();
const rows = (id: string) => {
  const menu = look(id)?.menu;
  return menu ? menuRows(menu) : [];
};
const press = (id: string, label: string) => {
  const row = rows(id).find((each) => "label" in each && each.label === label);
  if (row && "action" in row) void row.action?.({} as never);
};
const labels = (id: string) =>
  rows(id).map((each) => ("label" in each ? each.label : "header" in each ? each.header : "—"));

test("Do Not Disturb is in the tray while it is on, to be switched off", () => {
  showQuiet(ended.signal);
  expect(iconById("system-quiet")).toBeNull();
  setNoticeSettings({ quiet: true });
  changed();
  expect(look("system-quiet")?.label).toBe("Do Not Disturb");
  expect(labels("system-quiet")).toEqual(["Do Not Disturb", "—", "Notification Settings…"]);
  setNoticeSettings({ quiet: false });
  changed();
  expect(iconById("system-quiet")).toBeNull();
  expect(noticeSettings().quiet).toBe(false);
});

test("the keyboard's layout is, where there are two", () => {
  const de = { layout: "de", variant: "", name: "German" };
  const us = { layout: "us", variant: "", name: "English (US)" };
  const dvorak = { layout: "us", variant: "dvorak", name: "English (Dvorak)" };
  showLayout(ended.signal);
  publishKeyboard({ layouts: [de], active: 0 });
  changed();
  expect(iconById("system-keyboard")).toBeNull();
  publishKeyboard({ layouts: [de, us, dvorak], active: 0 });
  changed();
  expect(look("system-keyboard")).toMatchObject({ text: "DE", label: "German keyboard" });
  expect(labels("system-keyboard").slice(0, 3)).toEqual([de.name, us.name, dvorak.name]);
  publishKeyboard({ layouts: [de, us, dvorak], active: 2 });
  expect(layoutLetters(keyboardInUse() ?? { layouts: [], active: 0 })).toBe("US2");
});

test("whoever hears the microphone or uses the camera is named", () => {
  const input = {
    id: "mic",
    label: "Mic",
    kind: "other",
    builtIn: false,
    bluetooth: null,
    chosen: true,
    level: { volume: 1, muted: false, balance: null },
  } as const;
  let devices: SoundDevices = { outputs: [], inputs: [input], programs: [], listening: [] };
  let tell = () => {};
  const set: unknown[] = [];
  const unbind = bindSystemSoundHost({
    read: () => null,
    set: () => {},
    setMuted: () => {},
    subscribe: () => () => {},
    devices: () => devices,
    subscribeDevices(listener) {
      tell = listener;
      return () => {};
    },
    chooseOutput: () => Promise.resolve(),
    chooseInput: () => Promise.resolve(),
    setLevel: (...asked) => void set.push(asked),
    playTest: () => Promise.resolve(),
  });
  try {
    showListening(ended.signal);
    expect(iconById("system-microphone")).toBeNull();
    devices = { ...devices, listening: [{ program: "Firefox", input: "mic" }] };
    tell();
    expect(look("system-microphone")).toMatchObject({
      icon: "px-mic",
      label: "Firefox uses the microphone",
    });
    expect(labels("system-microphone")).toEqual([
      "Firefox",
      "Mute Microphone",
      "—",
      "Sound Settings…",
    ]);
    // Muted is said only when nothing that is heard is open.
    const webcam = { ...input, id: "webcam", label: "Webcam", chosen: false };
    const muted = { ...input, level: { ...input.level, muted: true } };
    const spy = { program: "Spy\n\u202e", input: "webcam" };
    devices = { ...devices, inputs: [muted, webcam], listening: [spy] };
    tell();
    expect(look("system-microphone")).toMatchObject({
      icon: "px-mic",
      label: "Spy uses the microphone",
      color: Color.warning,
    });
    press("system-microphone", "Mute Microphone");
    expect(set).toEqual([[{ kind: "input", id: "webcam" }, { muted: true }]]);
    devices = { ...devices, listening: [spy, { program: "Spy", input: "elsewhere" }] };
    tell();
    expect(look("system-microphone")?.icon).toBe("px-mic");
    devices = { ...devices, inputs: [muted], listening: [{ program: "Firefox", input: "mic" }] };
    tell();
    expect(look("system-microphone")).toMatchObject({
      icon: "px-mic-off",
      label: "Firefox uses the microphone, which is muted",
    });
    const cameras = signal<readonly string[]>(["Firefox", "Meeting"]);
    showWatching(ended.signal, cameras);
    expect(look("system-camera")?.label).toBe("Firefox and Meeting use the camera");
    cameras.set([]);
    expect(iconById("system-camera")).toBeNull();
  } finally {
    unbind();
  }
  expect(together(["a", "b", "c"])).toBe("a and 2 more");
});
