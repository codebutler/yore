// @ts-nocheck
import { test, expect } from "bun:test";
import { toMacKeyCode, MAP } from "./keymap.ts";

test("maps common keys to Mac key codes", () => {
  expect(toMacKeyCode("KeyA")).toBe(0x00);
  expect(toMacKeyCode("Enter")).toBe(0x24);
  expect(toMacKeyCode("Space")).toBe(0x31);
  expect(toMacKeyCode("Backspace")).toBe(0x33);
});

test("returns null for unmapped keys", () => {
  expect(toMacKeyCode("F13")).toBeNull();
});

test("no unintentional keymap collisions", () => {
  // These modifier pairs intentionally share a Mac code (Mac ADB does not
  // distinguish left/right for these keys).
  const allowed = new Set([
    JSON.stringify(["ShiftLeft", "ShiftRight"]), // 0x38
    JSON.stringify(["MetaLeft", "MetaRight"]), // 0x37
    JSON.stringify(["AltLeft", "AltRight"]), // 0x3a
  ]);

  // Build an inverse map: macCode → [codes that map to it]
  /** @type {Map<number, string[]>} */
  const inverse: Map<number, string[]> = new Map();
  for (const [code, mac] of Object.entries(MAP)) {
    if (!inverse.has(mac)) inverse.set(mac, []);
    inverse.get(mac).push(code);
  }

  for (const [_mac, codes] of inverse) {
    if (codes.length < 2) continue;
    const sorted = [...codes].sort();
    const key = JSON.stringify(sorted);
    expect(allowed.has(key)).toBe(true);
  }
});
