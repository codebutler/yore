// The keys of a shortcut as one text ("ctrl+alt+m"): from the event of a key,
// and from what a program would like (the freedesktop shortcuts specification:
// "CTRL+ALT+m", "LOGO+F9"). And which ones the desktop does not give away.
import { formatShortcut, parseChord } from "../../../sdk/gui/shortcuts.ts";
import { latinKey } from "../../../sdk/platform/native/latin-keys.ts";
import {
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { WINDOW_COMMAND_CHORDS } from "../../../sdk/system/windows/internal/window-commands.ts";

interface Held {
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const written = ({ ctrl, meta, alt, shift }: Held, key: string): string =>
  [ctrl && "ctrl", meta && "meta", alt && "alt", shift && "shift", key === " " ? "space" : key]
    .filter(Boolean)
    .join("+");

const MODIFIERS = new Set([
  "control",
  "shift",
  "alt",
  "meta",
  "altgraph",
  "capslock",
  "numlock",
  "scrolllock",
]);

/** The chord of a key's event; "" for a key that is none: a modifier, or one
 *  without a name. */
export function chordOf(values: NativeSkiaEvent["values"]): string {
  const at = (slot: number) => values[slot] ?? 0;
  const mapped = mapSdlShortcutKey({
    phase: 1,
    location: at(14) as 0 | 1 | 2 | 3,
    scancode: at(7),
    keycode: at(6),
    raw: 0,
    modifiers: at(8),
    repeat: false,
  });
  if (mapped.status !== "mapped") return "";
  const { code, key } = mapped.value;
  const held = nativeShortcutModifiers(at(8));
  // Shift+1 types another sign on each keyboard: the key is meant.
  const digit = held.shift ? /^Digit(.)$/.exec(code)?.[1] : undefined;
  const name = (digit ?? latinKey(key, at(7), code)).toLowerCase();
  return !name || MODIFIERS.has(name) ? "" : written(held, name);
}

/** xkb's names of keys, where they are not the browser's in small letters. */
const NAMES: Readonly<Record<string, string>> = {
  return: "enter",
  left: "arrowleft",
  right: "arrowright",
  up: "arrowup",
  down: "arrowdown",
  prior: "pageup",
  next: "pagedown",
  page_up: "pageup",
  page_down: "pagedown",
  print: "printscreen",
  menu: "contextmenu",
  plus: "+",
  minus: "-",
  equal: "=",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  apostrophe: "'",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
};
const OWN_NAMES =
  /^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4])|space|enter|escape|tab|backspace|insert|delete|home|end|pause)$/;
const HELD: Readonly<Record<string, keyof Held>> = {
  CTRL: "ctrl",
  ALT: "alt",
  SHIFT: "shift",
  LOGO: "meta",
};

/** The chord a program would like; "" for one that cannot be read. */
export function chordOfTrigger(trigger: string): string {
  const parts = trigger.trim().split("+");
  const key = (parts.pop() ?? "").toLowerCase();
  const held = { ctrl: false, meta: false, alt: false, shift: false };
  for (const part of parts) {
    const modifier = HELD[part.toUpperCase()];
    if (!modifier) return "";
    held[modifier] = true;
  }
  const name = NAMES[key] ?? (OWN_NAMES.test(key) ? key : "");
  return name && written(held, name);
}

export const chordText = (chord: string): string =>
  chord ? formatShortcut(chord, "other").replace(/\bMeta\b/, "Super") : "";

const normal = (chord: string): string => {
  const { key, ...held } = parseChord(chord);
  return written(held, key);
};

/** Keys of the desktop's that are no window's (settings-keyboard/shortcuts.ts
 *  lists them for the user). */
const DESKTOP_KEYS = [
  "ctrl+alt+space",
  "ctrl+alt+arrowleft",
  "ctrl+alt+arrowright",
  "ctrl+alt+backspace",
  "ctrl+alt+delete",
  "ctrl+alt+escape",
  "ctrl+alt+home",
  "ctrl+alt++",
  "ctrl+alt+-",
  "ctrl+alt+=",
  "ctrl+shift+p",
  "ctrl+`",
  "alt+tab",
  "alt+shift+tab",
  "alt+f2",
  "alt+f4",
  "meta+l",
  "meta+alt+s",
];
const TAKEN: ReadonlySet<string> = new Set(
  [...DESKTOP_KEYS, ...Object.values(WINDOW_COMMAND_CHORDS)].map(normal),
);

/** Why a program cannot have `chord`; null when it can. */
export function whyNot(chord: string): string | null {
  const { key, ctrl, meta, alt } = parseChord(chord);
  if (key.toLowerCase() === "printscreen") return "Print is for pictures of the screen.";
  // Keys no keyboard types with, which macro pads have.
  if (/^f(1[3-9]|2[0-4])$/i.test(key)) return null;
  if (!ctrl && !meta && !alt)
    return "Hold Ctrl, Alt or Super with it: the key alone is for typing.";
  if (TAKEN.has(normal(chord)) || (ctrl && alt && /^f\d+$/i.test(key)))
    return `${chordText(chord)} is the desktop's.`;
  if (ctrl && !meta && !alt && !parseChord(chord).shift)
    return `${chordText(chord)} is for the programs themselves. Hold Shift, Alt or Super too.`;
  return null;
}
