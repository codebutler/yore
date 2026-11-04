// Keyboard shortcut hints — keymap chords as the text a tooltip or menu row
// shows. A chord is the `cx.bindKeys` syntax: `[modifier+]*key`, modifiers
// ctrl / meta / alt / shift / mod (mod = Ctrl, or ⌘ on a Mac).
//
// The desktop's platform decides the spelling: "Ctrl+Shift+Z" elsewhere,
// "⇧⌘Z" on a Mac. The shell sets it once at boot (`setShortcutPlatform`,
// from the host's platform in shell/desktop-runtime.ts); DOM-free code and
// tests see "other" unless told.

export type ShortcutPlatform = "mac" | "other";

let platform: ShortcutPlatform = "other";
let browserTab = false;

/** Set once by the desktop at boot, from the browser's platform. */
export function setShortcutPlatform(value: ShortcutPlatform, inBrowserTab = false): void {
  platform = value;
  browserTab = inBrowserTab;
}

export function shortcutPlatform(): ShortcutPlatform {
  return platform;
}

export function shortcutsInBrowserTab(): boolean {
  return browserTab;
}

/** A normal Chromium tab reserves these window/tab chords before page keydown.
 * Keep the original for installed apps, native hosts, and fullscreen keyboard
 * lock, while offering a usable chord and hint in a browser tab. */
export function availableShortcuts(chords: readonly string[]): string[] {
  if (!browserTab) return [...chords];
  const result: string[] = [];
  for (const chord of chords) {
    const parsed = parseChord(chord);
    // Ctrl+Alt+Shift+W belongs to Close Window on non-Mac browser tabs.
    if (
      parsed.mod &&
      !parsed.ctrl &&
      !parsed.meta &&
      !parsed.alt &&
      (parsed.key === "n" ||
        parsed.key === "t" ||
        (parsed.key === "w" && !parsed.shift && platform !== "mac"))
    ) {
      const alternate = `mod+alt+${parsed.shift ? "shift+" : ""}${parsed.key}`;
      if (!result.includes(alternate)) result.push(alternate);
    }
    if (!result.includes(chord)) result.push(chord);
  }
  return result;
}

export interface Chord {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  mod: boolean;
}

const MODIFIER_NAMES = new Set(["ctrl", "meta", "alt", "shift", "mod"]);

/** Parse `[modifier+]*key`. If any `+`-separated prefix is NOT a known
 *  modifier, the whole string is a literal key — so bindings for "+" or "-"
 *  themselves work. "space" names the space bar. */
export function parseChord(chord: string): Chord {
  const out: Chord = { key: chord, ctrl: false, meta: false, alt: false, shift: false, mod: false };
  const lower = chord.toLowerCase();
  // A trailing "++" ("mod++") is modifiers and then the plus key itself.
  const plusKey = lower.length > 2 && lower.endsWith("++");
  const parts = (plusKey ? lower.slice(0, -2) : lower).split("+");
  if (plusKey) parts.push("+");
  if (parts.length > 1 && parts.slice(0, -1).every((p) => MODIFIER_NAMES.has(p))) {
    for (const p of parts.slice(0, -1)) out[p as "ctrl" | "meta" | "alt" | "shift" | "mod"] = true;
    out.key = parts[parts.length - 1] || "+";
  }
  // The space bar's key is " ", which no chord can be written with (a blank
  // chord is dropped), so it is spelled "space".
  if (out.key.toLowerCase() === "space") out.key = " ";
  return out;
}

/** The key names a shortcut may be written with, as a hint shows them
 *  ("Up", "Esc", "PgDn") or spelled out ("Delete", "PageDown"): the chord
 *  key each one is (`KeyboardEvent.key`, lowercased). */
const WRITTEN_KEYS: Readonly<Record<string, string>> = {
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  esc: "escape",
  del: "delete",
  ins: "insert",
  bksp: "backspace",
  pgup: "pageup",
  pgdn: "pagedown",
  break: "pause",
};

/**
 * A shortcut as a chord. A chord ("mod+shift+s", "ctrl+tab", "f5") is kept
 * as it is; a shortcut written the way a hint shows it off a Mac
 * ("Ctrl+Shift+S", "Alt+Up", "Del") becomes the chord that shows that way:
 * `Ctrl` — capitalised, as a hint writes it — is Ctrl or ⌘ (`mod`), and a
 * key name a hint uses is its key ("Up" is "arrowup", "PgDn" "pagedown").
 * A lowercase `ctrl` stays the Control key itself. Anything that is not
 * modifiers and a key is a literal key ("+", "-").
 */
export function chordOf(shortcut: string): string {
  const plusKey = shortcut.length > 2 && shortcut.endsWith("++");
  const parts = (plusKey ? shortcut.slice(0, -2) : shortcut).split("+");
  if (plusKey) parts.push("+");
  if (parts.length > 1 && !parts.slice(0, -1).every((p) => MODIFIER_NAMES.has(p.toLowerCase())))
    return shortcut;
  const key = parts.pop()!;
  const mods = parts.map((p) => (p === "Ctrl" ? "mod" : p.toLowerCase()));
  const lower = key.toLowerCase();
  return [...mods, WRITTEN_KEYS[lower] ?? lower].join("+");
}

/** The parts of a key press a chord is matched against. */
export interface ChordSample {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** Whether the focus is in a text field. */
  readonly inText: boolean;
  /** Whether the focus is in a control that uses the key itself (a list's arrows). */
  readonly inLocalControl?: boolean;
  /** The physical key ("KeyF"), when known: with Alt held a letter types
   *  another character on a Mac (⌥⇧F types "Ï"), and still names its key. */
  readonly code?: string;
}

const FUNCTION_KEY = /^f([1-9]|1[0-9]|2[0-4])$/;

/** Whether a key press runs a parsed chord: plain chords yield to text
 *  fields and local controls, except a function key (F1–F24), which neither
 *  types nor navigates (F5 runs a program from inside a code editor). An
 *  Alt chord matches its physical letter too, and a digit chord its
 *  physical digit while Shift or Alt changes the character it types. */
export function chordMatches(c: Chord, e: ChordSample): boolean {
  // Only the Mac's ⌥: Ctrl+Alt is Windows' AltGr, whose character (AltGr+B
  // types "{" on a Hungarian keyboard) must not become a Ctrl+Alt chord. A
  // Mac has no AltGr, so there ⌃⌥W (whose key is "∑") is the W chord too.
  const macAlt = e.alt && (!e.ctrl || platform === "mac");
  const letter = macAlt && /^[a-z]$/.test(c.key) && e.code === `Key${c.key.toUpperCase()}`;
  // Shift+1 types "!" and ⌥1 "¡": the digit is the physical key. Only when
  // the chord names the Shift held, so Ctrl+Shift+1 never runs Ctrl+1, and
  // never under AltGr (Ctrl+Alt), with or without Shift.
  const digit =
    /^[0-9]$/.test(c.key) &&
    e.code === `Digit${c.key}` &&
    c.shift === e.shift &&
    !(e.ctrl && e.alt) &&
    (e.shift || macAlt);
  const physical = letter || digit;
  if (c.key !== e.key.toLowerCase() && !physical) return false;
  // A chord with Ctrl, ⌘ or Alt is meant, even in a text field (⇧⌥F formats
  // the code being typed), and so is a function key.
  const plain = !(c.ctrl || c.meta || c.mod || c.alt) && !FUNCTION_KEY.test(c.key);
  // Typing wins: plain bindings step aside while a text input has focus.
  if (plain && e.inText) return false;
  // Focused retained controls (splitters, listboxes, trees, etc.) get the
  // same first refusal for their unmodified navigation keys.
  if (plain && e.inLocalControl) return false;
  if (c.mod ? !(e.ctrl || e.meta) : c.ctrl !== e.ctrl || c.meta !== e.meta) return false;
  if (c.alt !== e.alt) return false;
  // Shift is part of the produced character for printable keys ("+" is
  // shift+"=") — only enforce it for special keys (arrows, home/end, enter…),
  // where a shifted press usually means selection and must pass through.
  if (c.key.length > 1 && c.shift !== e.shift) return false;
  if (c.key.length === 1 && c.shift && !e.shift) return false;
  return true;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  escape: "Esc",
  " ": "Space",
  pause: "Break",
  cancel: "Break",
  pageup: "PgUp",
  pagedown: "PgDn",
};

const MAC_KEY_NAMES: Readonly<Record<string, string>> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "⎋",
  enter: "↩",
  backspace: "⌫",
  delete: "⌦",
  tab: "⇥",
};

/** A keymap chord as display text: `"mod+shift+z"` is `"Ctrl+Shift+Z"`, or
 *  `"⇧⌘Z"` on a Mac (modifiers in Apple's ⌃⌥⇧⌘ order, no separators). */
export function formatShortcut(chord: string, on: ShortcutPlatform = platform): string {
  const c = parseChord(chord);
  const lower = c.key.toLowerCase();
  const key =
    (on === "mac" ? MAC_KEY_NAMES[lower] : undefined) ??
    KEY_NAMES[lower] ??
    (lower.length === 1 ? lower.toUpperCase() : lower[0].toUpperCase() + lower.slice(1));
  if (on === "mac") {
    return (
      (c.ctrl ? "⌃" : "") +
      (c.alt ? "⌥" : "") +
      (c.shift ? "⇧" : "") +
      (c.mod || c.meta ? "⌘" : "") +
      key
    );
  }
  const parts: string[] = [];
  if (c.ctrl || c.mod) parts.push("Ctrl");
  if (c.meta) parts.push("Meta");
  if (c.alt) parts.push("Alt");
  if (c.shift) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** The desktop-wide editing commands' keys, where they differ by platform:
 *  Redo is ⇧⌘Z on a Mac and Ctrl+Y elsewhere. Any app binding these keys
 *  shows these hints (the document menu's Undo/Redo rows do). */
const STANDARD_CHORDS: Readonly<Record<string, { mac: string; other: string }>> = {
  undo: { mac: "mod+z", other: "mod+z" },
  redo: { mac: "mod+shift+z", other: "mod+y" },
  cut: { mac: "mod+x", other: "mod+x" },
  copy: { mac: "mod+c", other: "mod+c" },
  paste: { mac: "mod+v", other: "mod+v" },
  "select-all": { mac: "mod+a", other: "mod+a" },
  find: { mac: "mod+f", other: "mod+f" },
  print: { mac: "mod+p", other: "mod+p" },
};

export type StandardCommand =
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "paste"
  | "select-all"
  | "find"
  | "print";

/** The chord for a standard editing command on this platform. */
export function standardChord(command: StandardCommand, on: ShortcutPlatform = platform): string {
  return STANDARD_CHORDS[command][on];
}

/** A standard editing command's hint on this platform ("⇧⌘Z", "Ctrl+Y"). */
export function standardShortcut(
  command: StandardCommand,
  on: ShortcutPlatform = platform,
): string {
  return formatShortcut(standardChord(command, on), on);
}
