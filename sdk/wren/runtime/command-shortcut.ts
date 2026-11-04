// The stored spelling of a form command's shortcut (a Wren form's
// `commands:`, the Commands panel, `Command.shortcut` set from Wren): what a
// designer or program types, normalized ("ctrl+s" → "Ctrl+S"), and the
// toolkit chord the running form binds for it ("mod+s"). A function key may
// stand alone; anything else needs Ctrl or Alt, so a shortcut never takes a
// key the running form's text boxes and buttons need — and Alt alone never
// goes with a letter, a digit or Space: Option types a character with those
// on a Mac (⌥S is ß), and Alt+S is `&Save`'s access key. Pure.

import { parseChord, type Chord } from "../../gui/shortcuts.ts";

const MODIFIERS = ["Ctrl", "Alt", "Shift"] as const;
type Modifier = (typeof MODIFIERS)[number];

/** Every named key a shortcut can use: its stored name, its toolkit chord
 *  key (`KeyboardEvent.key`, lowercased), and the other spellings a
 *  designer may type for it (the name and chord key are spellings too). */
const NAMED_KEYS: readonly (readonly [name: string, chord: string, ...aliases: string[]])[] = [
  ["Delete", "delete", "del"],
  ["Insert", "insert", "ins"],
  ["Backspace", "backspace", "bksp"],
  ["Home", "home"],
  ["End", "end"],
  ["PageUp", "pageup", "pgup"],
  ["PageDown", "pagedown", "pgdn"],
  ["Up", "arrowup"],
  ["Down", "arrowdown"],
  ["Left", "arrowleft"],
  ["Right", "arrowright"],
  ["Space", "space"],
  ["Enter", "enter"],
  ["Escape", "escape", "esc"],
  ["Tab", "tab"],
];

const KEY_BY_SPELLING: ReadonlyMap<string, string> = new Map(
  NAMED_KEYS.flatMap(([name, chord, ...aliases]) =>
    [name.toLowerCase(), chord, ...aliases].map((spelling) => [spelling, name] as const),
  ),
);
const CHORD_KEY: ReadonlyMap<string, string> = new Map(
  NAMED_KEYS.map(([name, chord]) => [name, chord]),
);

function keyOf(part: string): string | null {
  if (/^[a-z0-9]$/i.test(part)) return part.toUpperCase();
  const f = /^f([0-9]{1,2})$/i.exec(part);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return `F${Number(f[1])}`;
  return KEY_BY_SPELLING.get(part.toLowerCase()) ?? null;
}

/** Whether Option (Alt) types a character with `key` on a Mac: a letter, a
 *  digit or Space (`key` a shortcut's key name or a chord's key). */
function optionTypes(key: string): boolean {
  return /^[a-z0-9]$/i.test(key) || key === " " || key.toLowerCase() === "space";
}

/** Why `normal` (Alt, no Ctrl, on a key Option types with) is refused. */
function altRefusal(normal: string): string {
  const key = normal.split("+").at(-1)!;
  const rest = normal.replace(/^Alt\+/, "");
  const what = key === "Space" ? "Space" : /[0-9]/.test(key) ? "a digit" : "a letter";
  const access = key === "Space" ? "" : `, and Alt with ${what} is a control's access key`;
  return `${normal} can't be a shortcut: on a Mac, Option with ${what} types a character${access}. Use Ctrl+${rest} or Ctrl+Alt+${rest}.`;
}

/** Normalize a shortcut ("ctrl+shift+s" → "Ctrl+Shift+S"). Throws with the
 *  reason when it is not one. A function key may stand alone; anything else
 *  needs Ctrl or Alt, so a shortcut never takes a key the running form's
 *  text boxes and buttons need; Alt without Ctrl never goes with a letter,
 *  a digit or Space. */
export function parseShortcut(text: string): string {
  const parts = text
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  // "Ctrl++" is not supported: a plus is not a key here.
  if (!parts.length) throw new Error("Type a shortcut like Ctrl+S or F5.");
  const mods = new Set<Modifier>();
  let key: string | null = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    const mod: Modifier | null =
      lower === "ctrl" || lower === "control" || lower === "cmd" || lower === "command"
        ? "Ctrl"
        : lower === "alt" || lower === "option"
          ? "Alt"
          : lower === "shift"
            ? "Shift"
            : null;
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (key !== null) throw new Error(`"${text}" names two keys; a shortcut has one.`);
    key = keyOf(part);
    if (key === null) throw new Error(`"${part}" is not a key a shortcut can use.`);
  }
  if (key === null) throw new Error(`"${text}" has no key, only modifiers.`);
  if (!/^F[0-9]+$/.test(key) && !mods.has("Ctrl") && !mods.has("Alt"))
    throw new Error(`${key} needs Ctrl or Alt: on its own it belongs to the window's controls.`);
  const normal = [...MODIFIERS.filter((m) => mods.has(m)), key].join("+");
  if (mods.has("Alt") && !mods.has("Ctrl") && optionTypes(key)) throw new Error(altRefusal(normal));
  return normal;
}

/** Whether a toolkit chord has Alt with no Ctrl or ⌘ on a key Option types
 *  a character with (a letter, a digit, Space). */
function altTypes(chord: Chord): boolean {
  return chord.alt && !chord.ctrl && !chord.meta && !chord.mod && optionTypes(chord.key);
}

/** A form command's shortcut as a toolkit chord: "Ctrl+Shift+S" (any case,
 *  `parseShortcut`'s spelling) is "mod+shift+s" — Ctrl is Ctrl or ⌘
 *  (`mod`). Anything `parseShortcut` refuses is taken as a chord already
 *  ("mod+s", "meta+k") and kept as written, unless it is Alt without Ctrl on
 *  a key Option types with: that throws, in either spelling. */
export function shortcutChord(shortcut: string): string {
  let normal: string;
  try {
    normal = parseShortcut(shortcut);
  } catch (error) {
    if (altTypes(parseChord(shortcut))) throw error;
    return shortcut;
  }
  const parts = normal.split("+");
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === "Ctrl" ? "mod" : m.toLowerCase()));
  return [...mods, CHORD_KEY.get(key) ?? key.toLowerCase()].join("+");
}
