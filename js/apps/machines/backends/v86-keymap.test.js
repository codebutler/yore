import { describe, expect, test } from "bun:test";
import { CODE_MAP, createKeyTranslator, scancodeFor } from "./v86-keymap.js";

describe("scancodeFor", () => {
  test("prefers KeyboardEvent.code over keyCode", () => {
    expect(scancodeFor("KeyA", 999)).toBe(30);
    expect(scancodeFor("Escape", 0)).toBe(1);
  });
  test("falls back to keyCode when code is empty", () => {
    // keyCode 27 → Escape (1) in the legacy table
    expect(scancodeFor("", 27)).toBe(1);
  });
  test("returns 0 for unmapped keys", () => {
    expect(scancodeFor("MadeUpKey", 0)).toBe(0);
  });
});

describe("createKeyTranslator", () => {
  test("make then break code for a normal key", () => {
    const t = createKeyTranslator();
    expect(t.translate("KeyA", 65, true)).toEqual([30]); // make
    expect(t.translate("KeyA", 65, false)).toEqual([30 | 128]); // break (0x80)
  });

  test("ignores release of a key never pressed", () => {
    const t = createKeyTranslator();
    expect(t.translate("KeyA", 65, false)).toEqual([]);
  });

  test("re-press without keyup emits a release first (non-repeat)", () => {
    const t = createKeyTranslator();
    expect(t.translate("KeyA", 65, true)).toEqual([30]);
    // second keydown, not an OS auto-repeat → release then make
    expect(t.translate("KeyA", 65, true, false)).toEqual([30 | 128, 30]);
  });

  test("OS auto-repeat keydown does not inject a release", () => {
    const t = createKeyTranslator();
    expect(t.translate("KeyA", 65, true)).toEqual([30]);
    expect(t.translate("KeyA", 65, true, true)).toEqual([30]);
  });

  test("extended scancode splits into 0xE0 prefix + low byte", () => {
    const t = createKeyTranslator();
    // ArrowUp = 57416 = 0xE048
    expect(CODE_MAP.ArrowUp).toBe(57416);
    expect(t.translate("ArrowUp", 38, true)).toEqual([0xe0, 0x48]);
    // break: 57416 | 128 = 57544 = 0xE0C8
    expect(t.translate("ArrowUp", 38, false)).toEqual([0xe0, 0xc8]);
  });

  test("releaseAll emits break codes for all held keys", () => {
    const t = createKeyTranslator();
    t.translate("ShiftLeft", 16, true); // 42
    t.translate("KeyA", 65, true); // 30
    const released = t.releaseAll().sort((a, b) => a - b);
    expect(released).toEqual([30 | 128, 42 | 128].sort((a, b) => a - b));
    // nothing held now
    expect(t.releaseAll()).toEqual([]);
  });
});
