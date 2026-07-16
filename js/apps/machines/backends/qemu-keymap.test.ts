import { describe, expect, test } from "bun:test";
import { qcodeForKeyEvent } from "./qemu-keymap.ts";

// The full QKeyCode name set from the pinned qemu-wasm fork's qapi/ui.json
// (QEMU 8.2). Every name the map emits must be a member, or the engine's
// qemu_wasm_qcode() resolver returns -1 and the key is silently dead.
const QKEYCODES = new Set(
  (
    "unmapped shift shift_r alt alt_r ctrl ctrl_r menu esc 1 2 3 4 5 6 7 8 9 0 " +
    "minus equal backspace tab q w e r t y u i o p bracket_left bracket_right " +
    "ret a s d f g h j k l semicolon apostrophe grave_accent backslash z x c v " +
    "b n m comma dot slash asterisk spc caps_lock f1 f2 f3 f4 f5 f6 f7 f8 f9 " +
    "f10 num_lock scroll_lock kp_divide kp_multiply kp_subtract kp_add kp_enter " +
    "kp_decimal sysrq kp_0 kp_1 kp_2 kp_3 kp_4 kp_5 kp_6 kp_7 kp_8 kp_9 less " +
    "f11 f12 print home pgup pgdn end left up down right insert delete stop " +
    "again props undo front copy open paste find cut lf help meta_l meta_r " +
    "compose pause ro hiragana henkan yen muhenkan katakanahiragana kp_comma " +
    "kp_equals power sleep wake audionext audioprev audiostop audioplay " +
    "audiomute volumeup volumedown mediaselect mail calculator computer " +
    "ac_home ac_back ac_forward ac_refresh ac_bookmarks lang1 lang2 f13 f14 " +
    "f15 f16 f17 f18 f19 f20 f21 f22 f23 f24"
  ).split(" "),
);

describe("qemu-keymap", () => {
  test("common keys map to expected QKeyCode names", () => {
    expect(qcodeForKeyEvent("KeyA")).toBe("a");
    expect(qcodeForKeyEvent("Digit1")).toBe("1");
    expect(qcodeForKeyEvent("Enter")).toBe("ret");
    expect(qcodeForKeyEvent("NumpadEnter")).toBe("kp_enter");
    expect(qcodeForKeyEvent("Space")).toBe("spc");
    expect(qcodeForKeyEvent("ShiftRight")).toBe("shift_r");
    expect(qcodeForKeyEvent("MetaLeft")).toBe("meta_l");
    expect(qcodeForKeyEvent("ArrowUp")).toBe("up");
    expect(qcodeForKeyEvent("Period")).toBe("dot");
  });

  test("unknown codes return undefined", () => {
    expect(qcodeForKeyEvent("LaunchApp1")).toBeUndefined();
    expect(qcodeForKeyEvent("")).toBeUndefined();
  });

  test("every emitted name is a valid QKeyCode member", () => {
    // Exercise the whole table through the public seam: every mapped code's
    // output must be in the enum. (Import of the raw table is avoided so the
    // module keeps a single export surface.)
    const codes = [
      "Escape,Digit1,Digit2,Digit3,Digit4,Digit5,Digit6,Digit7,Digit8,Digit9,Digit0",
      "Minus,Equal,Backspace,Tab,KeyQ,KeyW,KeyE,KeyR,KeyT,KeyY,KeyU,KeyI,KeyO,KeyP",
      "BracketLeft,BracketRight,Enter,ControlLeft,KeyA,KeyS,KeyD,KeyF,KeyG,KeyH",
      "KeyJ,KeyK,KeyL,Semicolon,Quote,Backquote,ShiftLeft,Backslash,KeyZ,KeyX",
      "KeyC,KeyV,KeyB,KeyN,KeyM,Comma,Period,Slash,ShiftRight,NumpadMultiply",
      "AltLeft,Space,CapsLock,F1,F2,F3,F4,F5,F6,F7,F8,F9,F10,F11,F12,NumLock",
      "ScrollLock,Numpad7,Numpad8,Numpad9,NumpadSubtract,Numpad4,Numpad5,Numpad6",
      "NumpadAdd,Numpad1,Numpad2,Numpad3,Numpad0,NumpadDecimal,NumpadEnter",
      "NumpadDivide,ControlRight,AltRight,Home,ArrowUp,PageUp,ArrowLeft",
      "ArrowRight,End,ArrowDown,PageDown,Insert,Delete,MetaLeft,MetaRight",
      "ContextMenu,PrintScreen,Pause,IntlBackslash,IntlRo,IntlYen",
    ]
      .join(",")
      .split(",");
    for (const code of codes) {
      const name = qcodeForKeyEvent(code);
      expect(name, `code ${code} should map`).toBeDefined();
      expect(QKEYCODES.has(/** @type {string} */ (name)), `${code} -> ${name}`).toBe(true);
    }
  });
});
