// A key as a browser names it (`KeyboardEvent.code` and `.key`), as what a
// Wayland program hears of it: the X11 number of the key, and the keysym of
// what it types.

/** The keys' Linux input numbers (linux/input-event-codes.h). An X11 keycode
 *  is 8 more. Runs of keys that lie next to each other are one string. */
const RUNS: readonly (readonly [number, string])[] = [
  [1, "Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal"],
  [14, "Backspace Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight"],
  [28, "Enter ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote"],
  [42, "ShiftLeft Backslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight"],
  [55, "NumpadMultiply AltLeft Space CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock"],
  [71, "Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd"],
  [79, "Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal"],
  [86, "IntlBackslash F11 F12 IntlRo"],
  [92, "Convert KanaMode NonConvert"],
  [96, "NumpadEnter ControlRight NumpadDivide PrintScreen AltRight"],
  [102, "Home ArrowUp PageUp ArrowLeft ArrowRight End ArrowDown PageDown Insert Delete"],
  [117, "NumpadEqual"],
  [119, "Pause"],
  [121, "NumpadComma Lang1 Lang2 IntlYen MetaLeft MetaRight ContextMenu"],
];

const KEYCODES: ReadonlyMap<string, number> = new Map(
  RUNS.flatMap(([first, codes]) =>
    codes.split(" ").map((code, index) => [code, first + index + 8] as const),
  ),
);

/** Keysyms of the keys that type nothing (X11's keysymdef.h). */
const KEYSYMS: Readonly<Record<string, number>> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Pause: 0xff13,
  ScrollLock: 0xff14,
  Escape: 0xff1b,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  PrintScreen: 0xff61,
  Insert: 0xff63,
  ContextMenu: 0xff67,
  NumLock: 0xff7f,
  CapsLock: 0xffe5,
  Delete: 0xffff,
  AltGraph: 0xfe03,
};

/** The two of a pair, left and right. */
const PAIRED: Readonly<Record<string, readonly [number, number]>> = {
  Shift: [0xffe1, 0xffe2],
  Control: [0xffe3, 0xffe4],
  Meta: [0xffeb, 0xffec],
  Alt: [0xffe9, 0xffea],
};

/** The X11 keycode of the key at `code`'s place, or 0. */
export function keycodeOf(code: string): number {
  return KEYCODES.get(code) ?? 0;
}

/** The keysym of what a key types or does, or 0. */
export function keysymOf(key: string, code: string): number {
  const [first, ...more] = key;
  if (first !== undefined && !more.length) {
    const point = first.codePointAt(0) ?? 0;
    // Latin-1 has its own numbers; the rest of Unicode is offset.
    return point < 0x100 ? point : 0x0100_0000 + point;
  }
  const pair = PAIRED[key];
  if (pair) return pair[code.endsWith("Right") ? 1 : 0];
  const f = /^F([1-9]|[12]\d)$/.exec(key);
  if (f) return 0xffbd + Number(f[1]);
  return KEYSYMS[key] ?? 0;
}
