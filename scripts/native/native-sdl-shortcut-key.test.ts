import { required } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";

import {
  isUnnamedKey,
  mapSdlShortcutKey,
  type NativeNumericKeyObservation,
  type NativeShortcutKey,
} from "../../sdk/platform/native/native-sdl-shortcut-key.ts";

/**
 * Test constants are transcribed from the pinned SDL 3.4.16
 * SDL_scancode.h/SDL_keycode.h used by build-macos-sdl3.mjs. They remain
 * independent of the implementation tables so a shifted SDL constant or an
 * accidentally widened mapper changes these vectors instead of self-passing.
 */

const SDL_SCANCODE_MASK = 0x4000_0000;

function named(scancode: number): number {
  return (SDL_SCANCODE_MASK | scancode) >>> 0;
}

function observation(
  overrides: Partial<NativeNumericKeyObservation> = {},
): NativeNumericKeyObservation {
  return {
    kind: 5,
    epoch: 1n,
    firstSequence: 1n,
    lastSequence: 1n,
    timestampNanoseconds: 1n,
    phase: 1,
    location: 0,
    scancode: 4,
    keycode: required("a".codePointAt(0), "scripts/native/native-sdl-shortcut-key.test.ts:35"),
    raw: 0,
    modifiers: 0,
    repeat: false,
    ...overrides,
  };
}

function mapped(overrides: Partial<NativeNumericKeyObservation> = {}): NativeShortcutKey {
  const result = mapSdlShortcutKey(observation(overrides));
  expect(result.status).toBe("mapped");
  if (result.status !== "mapped") throw new Error(`Expected mapped key, got ${result.reason}`);
  return result.value;
}

function unsupported(
  reason: Exclude<ReturnType<typeof mapSdlShortcutKey>, { status: "mapped" }>["reason"],
  overrides: Partial<NativeNumericKeyObservation>,
): void {
  expect(mapSdlShortcutKey(observation(overrides))).toEqual({ status: "unsupported", reason });
}

type PhysicalRow = readonly [scancode: number, code: string, location: 0 | 1 | 2 | 3];

const physicalRows: readonly PhysicalRow[] = (() => {
  const rows: PhysicalRow[] = [];
  for (let scancode = 4; scancode <= 29; scancode++)
    rows.push([scancode, `Key${String.fromCharCode(65 + scancode - 4)}`, 0]);
  for (let scancode = 30; scancode <= 38; scancode++)
    rows.push([scancode, `Digit${String(scancode - 29)}`, 0]);
  rows.push([39, "Digit0", 0]);
  rows.push(
    [40, "Enter", 0],
    [41, "Escape", 0],
    [42, "Backspace", 0],
    [43, "Tab", 0],
    [44, "Space", 0],
    [45, "Minus", 0],
    [46, "Equal", 0],
    [47, "BracketLeft", 0],
    [48, "BracketRight", 0],
    [49, "Backslash", 0],
    [51, "Semicolon", 0],
    [52, "Quote", 0],
    [53, "Backquote", 0],
    [54, "Comma", 0],
    [55, "Period", 0],
    [56, "Slash", 0],
    [57, "CapsLock", 0],
  );
  for (let scancode = 58; scancode <= 69; scancode++)
    rows.push([scancode, `F${String(scancode - 57)}`, 0]);
  rows.push(
    [70, "PrintScreen", 0],
    [71, "ScrollLock", 0],
    [72, "Pause", 0],
    [73, "Insert", 0],
    [74, "Home", 0],
    [75, "PageUp", 0],
    [76, "Delete", 0],
    [77, "End", 0],
    [78, "PageDown", 0],
    [79, "ArrowRight", 0],
    [80, "ArrowLeft", 0],
    [81, "ArrowDown", 0],
    [82, "ArrowUp", 0],
    [83, "NumLock", 0],
    [84, "NumpadDivide", 3],
    [85, "NumpadMultiply", 3],
    [86, "NumpadSubtract", 3],
    [87, "NumpadAdd", 3],
    [88, "NumpadEnter", 3],
  );
  for (let scancode = 89; scancode <= 97; scancode++)
    rows.push([scancode, `Numpad${String(scancode - 88)}`, 3]);
  rows.push(
    [98, "Numpad0", 3],
    [99, "NumpadDecimal", 3],
    [100, "IntlBackslash", 0],
    [101, "ContextMenu", 0],
    [103, "NumpadEqual", 3],
  );
  for (let scancode = 104; scancode <= 115; scancode++)
    rows.push([scancode, `F${String(scancode - 91)}`, 0]);
  rows.push(
    [133, "NumpadComma", 3],
    [224, "ControlLeft", 1],
    [225, "ShiftLeft", 1],
    [226, "AltLeft", 1],
    [227, "MetaLeft", 1],
    [228, "ControlRight", 2],
    [229, "ShiftRight", 2],
    [230, "AltRight", 2],
    [231, "MetaRight", 2],
  );
  return Object.freeze(rows);
})();

const namedRows = Object.freeze([
  [57, "CapsLock", 20],
  [58, "F1", 112],
  [69, "F12", 123],
  [70, "PrintScreen", 44],
  [71, "ScrollLock", 145],
  [72, "Pause", 19],
  [73, "Insert", 45],
  [74, "Home", 36],
  [75, "PageUp", 33],
  [77, "End", 35],
  [78, "PageDown", 34],
  [79, "ArrowRight", 39],
  [80, "ArrowLeft", 37],
  [81, "ArrowDown", 40],
  [82, "ArrowUp", 38],
  [83, "NumLock", 144],
  [84, "/", 111],
  [85, "*", 106],
  [86, "-", 109],
  [87, "+", 107],
  [88, "Enter", 13],
  [89, "1", 97],
  [90, "2", 98],
  [91, "3", 99],
  [92, "4", 100],
  [93, "5", 101],
  [94, "6", 102],
  [95, "7", 103],
  [96, "8", 104],
  [97, "9", 105],
  [98, "0", 96],
  [99, ".", 110],
  [101, "ContextMenu", 93],
  [103, "=", 0],
  [104, "F13", 124],
  [115, "F24", 135],
  [133, ",", 0],
  [224, "Control", 17],
  [225, "Shift", 16],
  [226, "Alt", 18],
  [227, "Meta", 91],
  [228, "Control", 17],
  [229, "Shift", 16],
  [230, "Alt", 18],
  [231, "Meta", 92],
] as const);

describe("native SDL shortcut key mapper", () => {
  test("maps the complete finite physical scancode and location table", () => {
    expect(physicalRows).toHaveLength(119);
    for (const [scancode, code, location] of physicalRows) {
      const value = mapped({ scancode, location });
      expect([scancode, value.code, value.location]).toEqual([scancode, code, location]);

      const wrongLocation = ((location + 1) % 4) as 0 | 1 | 2 | 3;
      unsupported("location-mismatch", { scancode, location: wrongLocation });
    }
  });

  test("shifted punctuation keeps the browser keyCode of its physical key", () => {
    const shifted = [
      ["!", 30, 49],
      ["@", 31, 50],
      ["#", 32, 51],
      ["$", 33, 52],
      ["%", 34, 53],
      ["^", 35, 54],
      ["&", 36, 55],
      ["*", 37, 56],
      ["(", 38, 57],
      [")", 39, 48],
      ["_", 45, 189],
      ["+", 46, 187],
      ["{", 47, 219],
      ["}", 48, 221],
      ["|", 49, 220],
      [":", 51, 186],
      ['"', 52, 222],
      ["<", 54, 188],
      [">", 55, 190],
      ["?", 56, 191],
      ["~", 53, 192],
    ] as const;
    for (const [key, scancode, keyCode] of shifted)
      expect(mapped({ scancode, keycode: key.charCodeAt(0), modifiers: 1 })).toMatchObject({
        key,
        keyCode,
      });
    expect(mapped({ scancode: 55, keycode: ">".charCodeAt(0) }).keyCode).toBe(190);
    expect(mapped({ scancode: 4, keycode: ">".charCodeAt(0) }).keyCode).toBe(0);
  });

  test("maps every supported named, function, modifier, and keypad key row", () => {
    for (const [scancode, key, keyCode] of namedRows) {
      const physical = required(
        physicalRows.find(([candidate]) => candidate === scancode),
        "scripts/native/native-sdl-shortcut-key.test.ts:228",
      );
      const value = mapped({ scancode, location: physical[2], keycode: named(scancode) });
      expect([scancode, value.key, value.keyCode]).toEqual([scancode, key, keyCode]);
    }

    for (let scancode = 59; scancode <= 68; scancode++) {
      const value = mapped({ scancode, keycode: named(scancode) });
      expect([value.key, value.keyCode]).toEqual([
        `F${String(scancode - 57)}`,
        111 + scancode - 57,
      ]);
    }
    for (let scancode = 105; scancode <= 114; scancode++) {
      const value = mapped({ scancode, keycode: named(scancode) });
      expect([value.key, value.keyCode]).toEqual([
        `F${String(scancode - 91)}`,
        111 + scancode - 91,
      ]);
    }
  });

  test("keeps physical code separate from the exact SDL-reported Unicode scalar", () => {
    expect(
      mapped({
        scancode: 20,
        keycode: required("a".codePointAt(0), "scripts/native/native-sdl-shortcut-key.test.ts:250"),
      }),
    ).toMatchObject({
      code: "KeyQ",
      key: "a",
      keyCode: 65,
    });
    expect(
      mapped({
        scancode: 4,
        keycode: required("é".codePointAt(0), "scripts/native/native-sdl-shortcut-key.test.ts:255"),
      }),
    ).toMatchObject({
      code: "KeyA",
      key: "é",
      keyCode: 0,
    });
    expect(
      mapped({
        scancode: 4,
        keycode: required("ф".codePointAt(0), "scripts/native/native-sdl-shortcut-key.test.ts:260"),
      }),
    ).toMatchObject({
      code: "KeyA",
      key: "ф",
      keyCode: 0,
    });
    expect(
      mapped({
        scancode: 4,
        keycode: required(
          "😀".codePointAt(0),
          "scripts/native/native-sdl-shortcut-key.test.ts:265",
        ),
      }),
    ).toMatchObject({
      code: "KeyA",
      key: "😀",
      keyCode: 0,
    });
  });

  test("does not transform SDL's reported key with Shift, Caps Lock, Num Lock, or Mode", () => {
    for (const modifiers of [1, 16, 32, 64, 1 | 16 | 32 | 64])
      expect(
        mapped({
          keycode: required(
            "é".codePointAt(0),
            "scripts/native/native-sdl-shortcut-key.test.ts:274",
          ),
          modifiers,
        }).key,
      ).toBe("é");
  });

  test("maps the finite legacy compatibility table and otherwise returns zero", () => {
    const namedLegacy = [
      [8, "Backspace", 8],
      [9, "Tab", 9],
      [13, "Enter", 13],
      [27, "Escape", 27],
      [32, " ", 32],
      [127, "Delete", 46],
    ] as const;
    for (const [keycode, key, legacy] of namedLegacy)
      expect(mapped({ keycode })).toMatchObject({ key, keyCode: legacy });

    for (let scalar = 48; scalar <= 57; scalar++)
      expect(mapped({ keycode: scalar }).keyCode).toBe(scalar);
    for (let scalar = 65; scalar <= 90; scalar++)
      expect(mapped({ keycode: scalar }).keyCode).toBe(scalar);
    for (let scalar = 97; scalar <= 122; scalar++)
      expect(mapped({ keycode: scalar }).keyCode).toBe(scalar - 32);

    const punctuation = [
      [";", 186],
      ["=", 187],
      [",", 188],
      ["-", 189],
      [".", 190],
      ["/", 191],
      ["`", 192],
      ["[", 219],
      ["\\", 220],
      ["]", 221],
      ["'", 222],
    ] as const;
    for (const [key, legacy] of punctuation)
      expect(
        mapped({
          keycode: required(
            key.codePointAt(0),
            "scripts/native/native-sdl-shortcut-key.test.ts:310",
          ),
        }).keyCode,
      ).toBe(legacy);

    for (const key of ["!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "+", "_"])
      expect(
        mapped({
          keycode: required(
            key.codePointAt(0),
            "scripts/native/native-sdl-shortcut-key.test.ts:313",
          ),
        }).keyCode,
      ).toBe(0);
    expect(
      mapped({
        keycode: required("é".codePointAt(0), "scripts/native/native-sdl-shortcut-key.test.ts:314"),
      }).keyCode,
    ).toBe(0);
  });

  test("preserves repeat only for key down and maps key up", () => {
    expect(mapped({ phase: 1, repeat: true })).toMatchObject({ kind: "down", repeat: true });
    expect(mapped({ phase: 1, repeat: false })).toMatchObject({ kind: "down", repeat: false });
    expect(mapped({ phase: 2, repeat: false })).toMatchObject({ kind: "up", repeat: false });
    unsupported("repeat-on-keyup", { phase: 2, repeat: true });
  });

  test("preserves all finite modifier diagnostics without changing key semantics", () => {
    const names = [
      "shift",
      "alt",
      "ctrl",
      "meta",
      "capsLock",
      "numLock",
      "mode",
      "scrollLock",
    ] as const;
    for (let bit = 0; bit < names.length; bit++) {
      const value = mapped({ modifiers: 1 << bit });
      for (const name of names) expect(value.modifiers[name]).toBe(name === names[bit]);
      expect(value.key).toBe("a");
    }
    expect(mapped({ modifiers: 0xff }).modifiers).toEqual({
      shift: true,
      alt: true,
      ctrl: true,
      meta: true,
      capsLock: true,
      numLock: true,
      mode: true,
      scrollLock: true,
    });
  });

  test("rejects unsupported physical values including the current broad keypad-range hazard", () => {
    for (const scancode of [0, 50, 102, 116, 135, 257, 258, 511])
      unsupported("physical-code", { scancode });

    // F13 is standard, not keypad. The current C++ range classification is a
    // separate prerequisite and must fail here instead of changing semantics.
    unsupported("location-mismatch", { scancode: 104, location: 3, keycode: named(104) });
  });

  test("rejects unsupported named values, controls, surrogates, and invalid scalars", () => {
    for (const keycode of [named(76), named(102), named(116), named(257), 0x2000_0001])
      unsupported("layout-key", { keycode });
    for (const keycode of [0, 1, 10, 31, 0x80, 0x9f, 0xd800, 0xdfff, 0x11_0000])
      unsupported("layout-key", { keycode });
  });

  test("names the reasons a host drops as unnamed keys, not faults", () => {
    expect(isUnnamedKey("physical-code")).toBe(true);
    expect(isUnnamedKey("layout-key")).toBe(true);
    for (const reason of [
      "invalid-number",
      "modifier-mask",
      "location-mismatch",
      "repeat-on-keyup",
    ] as const)
      expect(isUnnamedKey(reason)).toBe(false);
  });

  test("returns stable reasons for malformed values at the pure boundary", () => {
    const malformed = (value: Partial<Record<keyof NativeNumericKeyObservation, unknown>>) =>
      value as Partial<NativeNumericKeyObservation>;

    for (const value of [
      { phase: 0 },
      { phase: 3 },
      { location: 4 },
      { scancode: -1 },
      { scancode: 4.5 },
      { scancode: 512 },
      { keycode: -1 },
      { keycode: 0x1_0000_0000 },
      { raw: -1 },
      { raw: 0x1_0000 },
      { repeat: 1 },
    ])
      unsupported("invalid-number", malformed(value));

    for (const modifiers of [-1, 0x100, 1.5])
      unsupported("modifier-mask", malformed({ modifiers }));
  });

  test("returns deeply frozen values and frozen unsupported results", () => {
    const result = mapSdlShortcutKey(observation({ modifiers: 0xff }));
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.status).toBe("mapped");
    if (result.status !== "mapped") throw new Error("Expected mapped key");
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(result.value.modifiers)).toBe(true);

    const rejected = mapSdlShortcutKey(observation({ scancode: 0 }));
    expect(Object.isFrozen(rejected)).toBe(true);
  });

  test("is deterministic without retaining keyboard or coordinator state", () => {
    const input = observation({ phase: 1, repeat: true, modifiers: 0xa5, keycode: 0x1f600 });
    expect(mapSdlShortcutKey(input)).toEqual(mapSdlShortcutKey(input));

    // Matching-down, orphan-up, focus, and cancellation policy deliberately
    // remain with the shared keyboard broker rather than this value mapper.
    expect(mapSdlShortcutKey(observation({ phase: 2 }))).toMatchObject({ status: "mapped" });
  });
});
