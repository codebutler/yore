import { afterEach, beforeEach, expect, test } from "bun:test";
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import type { KeyboardSetup } from "../../../sdk/platform/native/linux/keyboard.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import {
  keyboardInUse,
  keyboardSettings,
  pointerSettings,
  setKeyboardSettings,
  setPointerSettings,
  useLayout,
} from "../../../sdk/system/input.ts";
import { latinKey, publishLatinKeys } from "../../../sdk/platform/native/latin-keys.ts";
import { followKeyboard, ownKeyboard } from "./typing.ts";

const de = { layout: "de", variant: "" };
const ru = { layout: "ru", variant: "" };
const us = { layout: "us", variant: "" };
const dvorak = { layout: "us", variant: "dvorak" };

let data: Map<string, string>;
let release: () => void;
/** The storage is changed by another program: a Settings panel. */
let elsewhere: (change: () => void) => void;
beforeEach(() => {
  data = new Map();
  const heard = new Set<(change: { key: string | null }) => void>();
  const local = {
    get: (name: string) => data.get(name) ?? null,
    set: (name: string, value: string) => void data.set(name, value),
    delete: (name: string) => void data.delete(name),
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
  elsewhere = (change) => {
    change();
    for (const listener of heard) listener({ key: null });
  };
});
afterEach(() => {
  release();
});

function start(own = ownKeyboard({ XKB_DEFAULT_LAYOUT: "de" })) {
  const set: KeyboardSetup[] = [];
  let layout = 0;
  const typing = followKeyboard({
    keyboard: {
      configure(setup) {
        if (setup.layouts.some((each) => each.layout === "gone")) throw new Error("no such layout");
        set.push(setup);
        layout = setup.active;
        return setup.layouts.some((each) => each.layout !== "ru") ? "    abc" : "       ";
      },
      layout: () => layout,
      choose(index) {
        layout = index;
      },
      giveReader() {},
      types: () => ({ text: "", shift: false, alt: false, ctrl: false, meta: false }),
      place: () => ({ evdev: 0, shift: false, altGr: false, text: "" }),
    },
    own,
    names: Promise.resolve([{ ...de, name: "German" }]),
  });
  return {
    typing,
    set,
    layout: () => layout,
    /** xkb's own key switched. */
    grouped(index: number) {
      layout = index;
      typing.look();
    },
  };
}

const space = (of: Partial<KeyInput> = {}) =>
  ({ kind: "down", key: " ", code: "Space", ctrl: true, alt: true, ...of }) as KeyInput;

test("the login's own keyboard is used until the user chooses one", async () => {
  expect(ownKeyboard({}).layouts).toEqual([us]);
  expect(ownKeyboard({ XKB_DEFAULT_LAYOUT: "us,de", XKB_DEFAULT_VARIANT: "dvorak" })).toEqual({
    layouts: [dvorak, de],
    model: "",
    options: "",
  });
  const it = start();
  expect(it.set).toMatchObject([{ layouts: [de], active: 0, delay: 400, rate: 30 }]);
  await Promise.resolve();
  expect(keyboardInUse()).toEqual({ layouts: [{ ...de, name: "German" }], active: 0 });
  elsewhere(() => {
    setKeyboardSettings({ layouts: [us, dvorak], rate: 50 });
  });
  expect(it.set.at(-1)).toMatchObject({ layouts: [us, dvorak], rate: 50 });
  expect(keyboardInUse()?.layouts[1]?.name).toBe("us dvorak");
  // Programs are not sent a keymap for every other setting that changes.
  elsewhere(() => {
    data.set("yore.volume", "1");
  });
  expect(it.set).toHaveLength(2);
  it.typing.dispose();
  expect(keyboardInUse()).toBeNull();
});

test("one layout follows another by the shortcut, the tray and xkb's own key", () => {
  setKeyboardSettings({ layouts: [us, de, dvorak] });
  const it = start();
  expect(it.typing.key(space({ alt: false }))).toBe(false);
  expect(it.typing.key(space())).toBe(true);
  expect(it.typing.key(space({ repeat: true }))).toBe(true);
  expect(it.typing.key(space({ kind: "up" }))).toBe(true);
  expect([it.layout(), keyboardInUse()?.active]).toEqual([1, 1]);
  elsewhere(() => {
    useLayout(us);
  });
  expect([it.layout(), keyboardInUse()?.active]).toEqual([0, 0]);
  it.grouped(2);
  expect(keyboardInUse()?.active).toBe(2);
  it.typing.dispose();
  // The next session begins with it, wherever it is in the list by then.
  setKeyboardSettings({ layouts: [dvorak, us] });
  expect(start().set.at(-1)?.active).toBe(0);
});

test("one layout alone leaves the shortcut to the program", () => {
  expect(start().typing.key(space())).toBe(false);
});

test("a layout that is not there leaves the computer's own", () => {
  setKeyboardSettings({ layouts: [{ layout: "gone", variant: "" }] });
  expect(start().set).toMatchObject([{ layouts: [de] }]);
  expect(keyboardInUse()?.layouts).toMatchObject([de]);
});

test("settings that nobody can mean are the nearest, or the usual, ones", () => {
  data.set("yore.keyboard", '{"layouts":[{"variant":"x"},3,{"layout":"de"}],"delay":5,"rate":"a"}');
  expect(keyboardSettings()).toEqual({ layouts: [de], delay: 100, rate: 30 });
  data.set("yore.pointer", '{"mouse":{"speed":9},"tap":0}');
  setPointerSettings({ leftHanded: true });
  expect(pointerSettings()).toEqual({
    mouse: { speed: 1, natural: false },
    touchpad: { speed: 0, natural: true },
    leftHanded: true,
    tap: true,
    pauseWhileTyping: true,
  });
});

test("a locked screen has the login's own layouts beside the user's", () => {
  setKeyboardSettings({ layouts: [us] });
  const { typing, set } = start();
  expect(typing.inUse()).toBeNull();
  typing.lockChanged(true);
  expect(set.at(-1)).toMatchObject({ layouts: [us, de], active: 0 });
  expect(typing.inUse()).toBe("us");
  typing.lockChanged(false);
  expect(set.at(-1)?.layouts).toEqual([us]);
  // Never more than the keyboard holds, and the first of the user's stays.
  setKeyboardSettings({ layouts: [us, dvorak, ru, { layout: "fr", variant: "" }] });
  typing.lockChanged(true);
  expect(set.at(-1)?.layouts).toEqual([us, dvorak, ru, de]);
});

test("a locked screen has a layout with Latin letters, whatever the user chose", () => {
  setKeyboardSettings({ layouts: [ru] });
  const { typing, set } = start(ownKeyboard({ XKB_DEFAULT_LAYOUT: "ru" }));
  expect(typing.inUse()).toBeNull();
  typing.lockChanged(true);
  expect(set.at(-1)?.layouts).toEqual([ru, us]);
  expect(typing.inUse()).toBe("ru");
  typing.next();
  expect(typing.inUse()).toBe("us");
  typing.lockChanged(false);
  expect(set.at(-1)).toMatchObject({ layouts: [ru], active: 0 });
  // Where there is one, nothing is added.
  setKeyboardSettings({ layouts: [ru, de] });
  typing.lockChanged(true);
  expect(set.at(-1)?.layouts).toEqual([ru, de]);
});

test("a locked screen has Latin letters though the login's layout is none that xkb knows", () => {
  const { typing, set } = start(ownKeyboard({ XKB_DEFAULT_LAYOUT: "gone" }));
  elsewhere(() => {
    setKeyboardSettings({ layouts: [ru] });
  });
  typing.lockChanged(true);
  expect(set.at(-1)?.layouts).toEqual([ru, us]);
  typing.lockChanged(false);
  expect(set.at(-1)?.layouts).toEqual([ru]);
  typing.dispose();
});

test("a shortcut has the Latin letter of the user's own layouts, else a US one", () => {
  const table = " ".repeat(20) + "a";
  expect(latinKey("й", 20, "KeyQ")).toBe("q");
  publishLatinKeys(table);
  expect(latinKey("й", 20, "KeyQ")).toBe("a");
  expect(latinKey("С", 6, "KeyC")).toBe("C");
  expect(latinKey("б", 54, "Comma")).toBe(",");
  for (const key of ["ä", "§", "Enter", "8"]) expect(latinKey(key, 20, "KeyQ")).toBe(key);
});
