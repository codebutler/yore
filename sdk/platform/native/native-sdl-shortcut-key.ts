import { latinKey } from "./latin-keys.ts";
import type { NativeInputObservation } from "./native-desktop-value-adapter.ts";

/**
 * Private shortcut-only interpretation of an admitted SDL keyboard value.
 *
 * Numeric constants are pinned to the SDL 3.4.16 SDL_scancode.h and
 * SDL_keycode.h used by scripts/native/build-macos-sdl3.mjs. `key` is the
 * value SDL reported under its configured SDL_HINT_KEYCODE_OPTIONS policy; it
 * is not evidence of a layout character until that host policy is selected
 * and verified. This mapper never derives text from a scancode or modifier;
 * only a shortcut's letter in a layout that has no Latin ones is named by its
 * place (latin-keys.ts).
 *
 * The finite legacy keyCode mapping below is Yore compatibility policy for
 * toolkit shortcuts, not a claim of universal browser or keyboard-layout
 * parity. Text, composition, and IME input require the editing-session path.
 */

export type NativeNumericKeyObservation = Pick<
  Extract<NativeInputObservation, { kind: 5 }>,
  "location" | "scancode" | "keycode" | "raw" | "modifiers" | "repeat"
> & { readonly phase: number };

/** Private SDL modifier diagnostics. Lock and Mode values are retained here;
 * this does not add them to the shared keyboard modifier contract. */
export type NativeShortcutModifiers = Readonly<{
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  capsLock: boolean;
  numLock: boolean;
  mode: boolean;
  scrollLock: boolean;
}>;

export type NativeShortcutKey = Readonly<{
  kind: "down" | "up";
  code: string;
  key: string;
  keyCode: number;
  location: 0 | 1 | 2 | 3;
  repeat: boolean;
  modifiers: NativeShortcutModifiers;
}>;

export type NativeShortcutKeyUnsupportedReason =
  | "invalid-number"
  | "modifier-mask"
  | "physical-code"
  | "layout-key"
  | "location-mismatch"
  | "repeat-on-keyup";

export type NativeShortcutKeyResult =
  | Readonly<{ status: "mapped"; value: NativeShortcutKey }>
  | Readonly<{ status: "unsupported"; reason: NativeShortcutKeyUnsupportedReason }>;

type KeyLocation = 0 | 1 | 2 | 3;
type PhysicalKey = Readonly<{ code: string; location: KeyLocation }>;

const SDL_SCANCODE_MASK = 0x4000_0000;
const MAX_SCANCODE = 511;
const MAX_U32 = 0xffff_ffff;
const MAX_RAW = 0xffff;
const ALL_MODIFIERS = 0xff;

const MODIFIER_SHIFT = 1 << 0;
const MODIFIER_ALT = 1 << 1;
const MODIFIER_CONTROL = 1 << 2;
const MODIFIER_META = 1 << 3;
const MODIFIER_CAPS_LOCK = 1 << 4;
const MODIFIER_NUM_LOCK = 1 << 5;
const MODIFIER_MODE = 1 << 6;
const MODIFIER_SCROLL_LOCK = 1 << 7;

const STANDARD_CODES = Object.freeze({
  40: "Enter",
  41: "Escape",
  42: "Backspace",
  43: "Tab",
  44: "Space",
  45: "Minus",
  46: "Equal",
  47: "BracketLeft",
  48: "BracketRight",
  49: "Backslash",
  51: "Semicolon",
  52: "Quote",
  53: "Backquote",
  54: "Comma",
  55: "Period",
  56: "Slash",
  57: "CapsLock",
  70: "PrintScreen",
  71: "ScrollLock",
  72: "Pause",
  73: "Insert",
  74: "Home",
  75: "PageUp",
  76: "Delete",
  77: "End",
  78: "PageDown",
  79: "ArrowRight",
  80: "ArrowLeft",
  81: "ArrowDown",
  82: "ArrowUp",
  83: "NumLock",
  100: "IntlBackslash",
  101: "ContextMenu",
} as const);

const NUMPAD_CODES = Object.freeze({
  84: "NumpadDivide",
  85: "NumpadMultiply",
  86: "NumpadSubtract",
  87: "NumpadAdd",
  88: "NumpadEnter",
  89: "Numpad1",
  90: "Numpad2",
  91: "Numpad3",
  92: "Numpad4",
  93: "Numpad5",
  94: "Numpad6",
  95: "Numpad7",
  96: "Numpad8",
  97: "Numpad9",
  98: "Numpad0",
  99: "NumpadDecimal",
  103: "NumpadEqual",
  133: "NumpadComma",
} as const);

const MODIFIER_CODES = Object.freeze({
  224: Object.freeze({ code: "ControlLeft", location: 1 as const }),
  225: Object.freeze({ code: "ShiftLeft", location: 1 as const }),
  226: Object.freeze({ code: "AltLeft", location: 1 as const }),
  227: Object.freeze({ code: "MetaLeft", location: 1 as const }),
  228: Object.freeze({ code: "ControlRight", location: 2 as const }),
  229: Object.freeze({ code: "ShiftRight", location: 2 as const }),
  230: Object.freeze({ code: "AltRight", location: 2 as const }),
  231: Object.freeze({ code: "MetaRight", location: 2 as const }),
} as const);

const NAMED_STANDARD_KEYS = Object.freeze({
  57: "CapsLock",
  70: "PrintScreen",
  71: "ScrollLock",
  72: "Pause",
  73: "Insert",
  74: "Home",
  75: "PageUp",
  77: "End",
  78: "PageDown",
  79: "ArrowRight",
  80: "ArrowLeft",
  81: "ArrowDown",
  82: "ArrowUp",
  83: "NumLock",
  101: "ContextMenu",
  224: "Control",
  225: "Shift",
  226: "Alt",
  227: "Meta",
  228: "Control",
  229: "Shift",
  230: "Alt",
  231: "Meta",
} as const);

const NAMED_NUMPAD_KEYS = Object.freeze({
  84: "/",
  85: "*",
  86: "-",
  87: "+",
  88: "Enter",
  89: "1",
  90: "2",
  91: "3",
  92: "4",
  93: "5",
  94: "6",
  95: "7",
  96: "8",
  97: "9",
  98: "0",
  99: ".",
  103: "=",
  133: ",",
} as const);

const LEGACY_NAMED_KEY_CODES = Object.freeze({
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  " ": 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PrintScreen: 44,
  Insert: 45,
  Delete: 46,
  ContextMenu: 93,
  NumLock: 144,
  ScrollLock: 145,
} as const);

const LEGACY_PUNCTUATION_KEY_CODES = Object.freeze({
  ";": 186,
  "=": 187,
  ",": 188,
  "-": 189,
  ".": 190,
  "/": 191,
  "`": 192,
  "[": 219,
  "\\": 220,
  "]": 221,
  "'": 222,
} as const);

// Browser keyCode identifies the physical printable key even when Shift
// changes its character. SDL reports the resulting character separately.
const LEGACY_SHIFTED_PUNCTUATION = Object.freeze({
  "!": { code: "Digit1", keyCode: 49 },
  "@": { code: "Digit2", keyCode: 50 },
  "#": { code: "Digit3", keyCode: 51 },
  $: { code: "Digit4", keyCode: 52 },
  "%": { code: "Digit5", keyCode: 53 },
  "^": { code: "Digit6", keyCode: 54 },
  "&": { code: "Digit7", keyCode: 55 },
  "*": { code: "Digit8", keyCode: 56 },
  "(": { code: "Digit9", keyCode: 57 },
  ")": { code: "Digit0", keyCode: 48 },
  _: { code: "Minus", keyCode: 189 },
  "+": { code: "Equal", keyCode: 187 },
  "{": { code: "BracketLeft", keyCode: 219 },
  "}": { code: "BracketRight", keyCode: 221 },
  "|": { code: "Backslash", keyCode: 220 },
  ":": { code: "Semicolon", keyCode: 186 },
  '"': { code: "Quote", keyCode: 222 },
  "<": { code: "Comma", keyCode: 188 },
  ">": { code: "Period", keyCode: 190 },
  "?": { code: "Slash", keyCode: 191 },
  "~": { code: "Backquote", keyCode: 192 },
} as const);

const LEGACY_NUMPAD_CODES = Object.freeze({
  Numpad0: 96,
  Numpad1: 97,
  Numpad2: 98,
  Numpad3: 99,
  Numpad4: 100,
  Numpad5: 101,
  Numpad6: 102,
  Numpad7: 103,
  Numpad8: 104,
  Numpad9: 105,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumpadEnter: 13,
} as const);

function own(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function unsupported(reason: NativeShortcutKeyUnsupportedReason): NativeShortcutKeyResult {
  return Object.freeze({ status: "unsupported", reason });
}

function boundedInteger(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function physicalKey(scancode: number): PhysicalKey | null {
  if (scancode >= 4 && scancode <= 29)
    return Object.freeze({ code: `Key${String.fromCharCode(65 + scancode - 4)}`, location: 0 });
  if (scancode >= 30 && scancode <= 38)
    return Object.freeze({ code: `Digit${String(scancode - 29)}`, location: 0 });
  if (scancode === 39) return Object.freeze({ code: "Digit0", location: 0 });
  if (scancode >= 58 && scancode <= 69)
    return Object.freeze({ code: `F${String(scancode - 57)}`, location: 0 });
  if (scancode >= 104 && scancode <= 115)
    return Object.freeze({ code: `F${String(scancode - 91)}`, location: 0 });

  if (own(STANDARD_CODES, scancode))
    return Object.freeze({
      code: STANDARD_CODES[scancode as unknown as keyof typeof STANDARD_CODES],
      location: 0,
    });
  if (own(NUMPAD_CODES, scancode))
    return Object.freeze({
      code: NUMPAD_CODES[scancode as unknown as keyof typeof NUMPAD_CODES],
      location: 3,
    });
  if (own(MODIFIER_CODES, scancode))
    return MODIFIER_CODES[scancode as unknown as keyof typeof MODIFIER_CODES];
  return null;
}

function scancodeKeycode(scancode: number): number {
  return (SDL_SCANCODE_MASK | scancode) >>> 0;
}

function namedKey(keycode: number): string | null {
  if (keycode >= scancodeKeycode(58) && keycode <= scancodeKeycode(69))
    return `F${String(keycode - scancodeKeycode(57))}`;
  if (keycode >= scancodeKeycode(104) && keycode <= scancodeKeycode(115))
    return `F${String(keycode - scancodeKeycode(91))}`;

  const scancode = keycode - SDL_SCANCODE_MASK;
  if (own(NAMED_STANDARD_KEYS, scancode))
    return NAMED_STANDARD_KEYS[scancode as unknown as keyof typeof NAMED_STANDARD_KEYS];
  if (own(NAMED_NUMPAD_KEYS, scancode))
    return NAMED_NUMPAD_KEYS[scancode as unknown as keyof typeof NAMED_NUMPAD_KEYS];
  return null;
}

function reportedKey(keycode: number): string | null {
  const named = namedKey(keycode);
  if (named !== null) return named;

  if (keycode === 8) return "Backspace";
  if (keycode === 9) return "Tab";
  if (keycode === 13) return "Enter";
  if (keycode === 27) return "Escape";
  if (keycode === 32) return " ";
  if (keycode === 127) return "Delete";

  if (
    keycode < 0x20 ||
    (keycode >= 0x7f && keycode <= 0x9f) ||
    (keycode >= 0xd800 && keycode <= 0xdfff) ||
    keycode > 0x10_ffff
  )
    return null;
  return String.fromCodePoint(keycode);
}

function legacyKeyCode(key: string, code: string, location: KeyLocation): number {
  if (own(LEGACY_NUMPAD_CODES, code))
    return LEGACY_NUMPAD_CODES[code as keyof typeof LEGACY_NUMPAD_CODES];
  if (code.startsWith("Numpad")) return 0;
  if (code === "MetaLeft") return location === 1 ? 91 : 0;
  if (code === "MetaRight") return location === 2 ? 92 : 0;
  if (own(LEGACY_NAMED_KEY_CODES, key))
    return LEGACY_NAMED_KEY_CODES[key as keyof typeof LEGACY_NAMED_KEY_CODES];
  if (key.length === 1) {
    const scalar = key.charCodeAt(0);
    if (scalar >= 48 && scalar <= 57) return scalar;
    if (scalar >= 65 && scalar <= 90) return scalar;
    if (scalar >= 97 && scalar <= 122) return scalar - 32;
  }
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(key)) return 111 + Number(key.slice(1));
  if (own(LEGACY_PUNCTUATION_KEY_CODES, key))
    return LEGACY_PUNCTUATION_KEY_CODES[key as keyof typeof LEGACY_PUNCTUATION_KEY_CODES];
  if (own(LEGACY_SHIFTED_PUNCTUATION, key)) {
    const shifted = LEGACY_SHIFTED_PUNCTUATION[key as keyof typeof LEGACY_SHIFTED_PUNCTUATION];
    if (code === shifted.code) return shifted.keyCode;
  }
  return 0;
}

export function nativeShortcutModifiers(mask: number): NativeShortcutModifiers {
  return Object.freeze({
    shift: (mask & MODIFIER_SHIFT) !== 0,
    alt: (mask & MODIFIER_ALT) !== 0,
    ctrl: (mask & MODIFIER_CONTROL) !== 0,
    meta: (mask & MODIFIER_META) !== 0,
    capsLock: (mask & MODIFIER_CAPS_LOCK) !== 0,
    numLock: (mask & MODIFIER_NUM_LOCK) !== 0,
    mode: (mask & MODIFIER_MODE) !== 0,
    scrollLock: (mask & MODIFIER_SCROLL_LOCK) !== 0,
  });
}

/** Whether an unsupported result is a key real hardware sends that this
 *  vocabulary has no name for (a JIS Eisu/Kana/Yen key, a media key, a layout
 *  key with no character): the host drops it, having nothing to route. Every
 *  other reason is a malformed value from the helper, which the host reports
 *  as a fault. */
export function isUnnamedKey(reason: NativeShortcutKeyUnsupportedReason): boolean {
  return reason === "physical-code" || reason === "layout-key";
}

export function mapSdlShortcutKey(
  observation: NativeNumericKeyObservation,
): NativeShortcutKeyResult {
  if (
    !boundedInteger(observation.phase, 2) ||
    (observation.phase !== 1 && observation.phase !== 2) ||
    !boundedInteger(observation.location, 3) ||
    !boundedInteger(observation.scancode, MAX_SCANCODE) ||
    !boundedInteger(observation.keycode, MAX_U32) ||
    !boundedInteger(observation.raw, MAX_RAW) ||
    typeof observation.repeat !== "boolean"
  )
    return unsupported("invalid-number");
  if (!boundedInteger(observation.modifiers, ALL_MODIFIERS)) return unsupported("modifier-mask");

  const physical = physicalKey(observation.scancode);
  if (physical === null) return unsupported("physical-code");
  if (physical.location !== observation.location) return unsupported("location-mismatch");
  if (observation.phase === 2 && observation.repeat) return unsupported("repeat-on-keyup");

  const typed = reportedKey(observation.keycode);
  if (typed === null) return unsupported("layout-key");
  const modifiers = nativeShortcutModifiers(observation.modifiers);
  const key =
    modifiers.ctrl || modifiers.alt || modifiers.meta
      ? latinKey(typed, observation.scancode, physical.code)
      : typed;

  const value: NativeShortcutKey = Object.freeze({
    kind: observation.phase === 1 ? "down" : "up",
    code: physical.code,
    key,
    keyCode: legacyKeyCode(key, physical.code, physical.location),
    location: physical.location,
    repeat: observation.repeat,
    modifiers,
  });
  return Object.freeze({ status: "mapped", value });
}

interface KeyTables {
  readonly codes: ReadonlyMap<
    string,
    { readonly scancode: number; readonly location: KeyLocation }
  >;
  readonly names: ReadonlyMap<string, number>;
}
let tables: KeyTables | null = null;
/** Every key this vocabulary has, by what a browser calls it. */
function readTables(): KeyTables {
  const codes = new Map<string, { scancode: number; location: KeyLocation }>();
  const names = new Map<string, number>();
  for (const keycode of [8, 9, 13, 27, 127]) names.set(reportedKey(keycode) ?? "", keycode);
  for (let scancode = 0; scancode <= 231; scancode++) {
    const physical = physicalKey(scancode);
    if (!physical) continue;
    codes.set(physical.code, { scancode, location: physical.location });
    const name = namedKey(scancodeKeycode(scancode));
    // A keypad's characters are typed by the other keys too.
    if (name && name.length > 1 && !names.has(name)) names.set(name, scancodeKeycode(scancode));
  }
  return { codes, names };
}

/** A key as a browser names it, in SDL's numbers: what `mapSdlShortcutKey`
 *  reads back as the same key. Null for a place no key here has. */
export function sdlKeyOf(
  code: string,
  key: string,
): Readonly<{ scancode: number; keycode: number; location: KeyLocation }> | null {
  tables ??= readTables();
  const physical = tables.codes.get(code);
  if (!physical) return null;
  const typed = Array.from(key).length === 1 ? key.codePointAt(0) : tables.names.get(key);
  // A keypad's keys are themselves, whatever they type.
  const keycode =
    physical.location === 3 || typed === undefined ? scancodeKeycode(physical.scancode) : typed;
  return Object.freeze({ ...physical, keycode });
}

/** The USB usage number of a physical key ("KeyA"), which is what SDL numbers
 *  keys by; null for one it does not know. */
export function usageOfCode(code: string): number | null {
  tables ??= readTables();
  return tables.codes.get(code)?.scancode ?? null;
}
