import { expect, test } from "bun:test";
import { Command } from "../commands.ts";
import {
  genericKeyDefault,
  holdKey,
  holdForCommandKey,
  matchesLiveCommandKey,
  windowKey,
  type KeySample,
} from "./key-hold-policy.ts";

const key = (over: Partial<KeySample> = {}): KeySample => ({
  kind: "down",
  key: "a",
  code: "KeyA",
  repeat: false,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  composing: false,
  ...over,
});

test("a held key: one with a default someone can re-apply, and a KeyDown to hear it", () => {
  // A TextBox typing a character, heard by the TextBox's own KeyDown.
  expect(holdKey(key(), "replay", true, false)).toBe(true);
  // Plain typing that only the form listens to is not held (typing pays nothing).
  expect(holdKey(key(), "replay", false, true)).toBe(false);
  // Ctrl+S: Wrench's own window-level key (a menu shortcut) — held for either.
  expect(holdKey(key({ key: "s", ctrl: true }), "none", false, true)).toBe(true);
  expect(holdKey(key({ key: "s", ctrl: true }), "none", false, false)).toBe(false);
  // Enter / Escape (Default / Cancel), F-keys, Alt+letter.
  expect(holdKey(key({ key: "Enter" }), "none", false, true)).toBe(true);
  expect(holdKey(key({ key: "F5" }), null, false, true)).toBe(true);
  expect(holdKey(key({ key: "s", code: "KeyS", alt: true }), null, false, true)).toBe(true);
  // Never: caret keys, a control's native-only key, composition, KeyUp.
  expect(holdKey(key({ key: "ArrowLeft" }), "none", true, true)).toBe(false);
  expect(holdKey(key({ key: "c", ctrl: true }), "native", true, true)).toBe(false);
  expect(holdKey(key({ composing: true }), "replay", true, true)).toBe(false);
  expect(holdKey(key({ kind: "up" }), "replay", true, true)).toBe(false);
  expect(windowKey(key())).toBe(false);
  expect(genericKeyDefault(key())).toBe("native");
  expect(genericKeyDefault(key({ key: "Enter" }))).toBe("none");
});
test("a live navigation or Alt command waits for KeyDown's first refusal", () => {
  const up = key({ key: "ArrowUp", code: "ArrowUp" });
  const altUp = key({ key: "ArrowUp", code: "ArrowUp", alt: true });
  // These keys used to run a command synchronously before the form's async
  // KeyDown could call preventDefault(). Holding gives that handler a serial.
  expect(holdKey(up, "native", false, true)).toBe(false);
  expect(holdForCommandKey(up, "native", false, true, true)).toBe(true);
  expect(holdForCommandKey(altUp, "none", false, true, true)).toBe(true);
  expect(holdForCommandKey(up, "native", false, true, false)).toBe(false);
  expect(holdForCommandKey(up, "native", false, false, true)).toBe(false);
  expect(holdForCommandKey(key({ kind: "up" }), "native", false, true, true)).toBe(false);
});

test("a command on ⌘P is no live command for ⇧⌘P", () => {
  const print = new Command("page.print", "Print…").shortcut("mod+p");
  const press = { key: "p", code: "KeyP", ctrl: true, meta: false, alt: false, inText: true };
  expect(matchesLiveCommandKey([print], { ...press, shift: false })).toBe(true);
  expect(matchesLiveCommandKey([print], { ...press, key: "P", shift: true })).toBe(false);
});
