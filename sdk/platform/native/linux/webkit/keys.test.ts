import { expect, test } from "bun:test";
import { keycodeOf, keysymOf } from "./keys.ts";

test("a key's place is its X11 keycode", () => {
  // `xev` on a PC keyboard.
  const known = {
    Escape: 9,
    Digit1: 10,
    KeyQ: 24,
    Enter: 36,
    KeyA: 38,
    ShiftLeft: 50,
    KeyZ: 52,
    Slash: 61,
    ShiftRight: 62,
    Space: 65,
    F1: 67,
    F10: 76,
    F11: 95,
    ControlRight: 105,
    AltRight: 108,
    Home: 110,
    ArrowUp: 111,
    PageDown: 117,
    Delete: 119,
    MetaLeft: 133,
    ContextMenu: 135,
  };
  for (const [code, keycode] of Object.entries(known)) expect(keycodeOf(code)).toBe(keycode);
  expect(keycodeOf("Nowhere")).toBe(0);
});

test("what a key types is its keysym", () => {
  expect(keysymOf("a", "KeyA")).toBe(0x61);
  expect(keysymOf("A", "KeyA")).toBe(0x41);
  expect(keysymOf("é", "Digit2")).toBe(0xe9);
  expect(keysymOf("€", "KeyE")).toBe(0x0100_20ac);
  expect(keysymOf("Enter", "NumpadEnter")).toBe(0xff0d);
  expect(keysymOf("Shift", "ShiftRight")).toBe(0xffe2);
  expect(keysymOf("Control", "ControlLeft")).toBe(0xffe3);
  expect(keysymOf("F5", "F5")).toBe(0xffc2);
  expect(keysymOf("Unidentified", "")).toBe(0);
});
