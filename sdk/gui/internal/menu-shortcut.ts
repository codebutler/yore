// The shortcut a menu item answers to: parsed from what a program or a
// designer types ("ctrl+s" → "Ctrl+S") and matched against a key stroke.
// A function key may stand alone; anything else needs Ctrl or Alt, so a
// shortcut never takes a key the window's text boxes and buttons need. Pure.

const MODIFIERS = ["Ctrl", "Alt", "Shift"] as const;
type Modifier = (typeof MODIFIERS)[number];

const NAMED_KEYS: Readonly<Record<string, string>> = {
  del: "Delete",
  delete: "Delete",
  ins: "Insert",
  insert: "Insert",
  backspace: "Backspace",
  bksp: "Backspace",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  space: "Space",
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
};

function keyOf(part: string): string | null {
  if (/^[a-z0-9]$/i.test(part)) return part.toUpperCase();
  const f = /^f([0-9]{1,2})$/i.exec(part);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return `F${Number(f[1])}`;
  return NAMED_KEYS[part.toLowerCase()] ?? null;
}

/** Normalize a shortcut ("ctrl+shift+s" → "Ctrl+Shift+S"). Throws with the
 *  reason when it is not one. A function key may stand alone; anything else
 *  needs Ctrl or Alt, so a shortcut never takes a key the running form's
 *  text boxes and buttons need. */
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
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join("+");
}

/** A key stroke as the toolkit reports it. */
export interface ShortcutStroke {
  readonly key: string;
  readonly code: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  " ": "Space",
};

/** The stroke as a normalized shortcut ("Ctrl+S"), or null when it could not
 *  be one. Ctrl is Ctrl or ⌘; letters and digits come from the physical key
 *  so Alt's and Shift's characters still match. */
export function strokeShortcut(stroke: ShortcutStroke): string | null {
  let key: string | null = null;
  const letter = /^Key([A-Z])$/.exec(stroke.code) ?? /^Digit([0-9])$/.exec(stroke.code);
  if (letter) key = letter[1]!;
  else key = keyOf(KEY_NAMES[stroke.key] ?? stroke.key);
  if (key === null) return null;
  const mods = [
    stroke.ctrl || stroke.meta ? "Ctrl" : null,
    stroke.alt ? "Alt" : null,
    stroke.shift ? "Shift" : null,
  ].filter(Boolean);
  return [...mods, key].join("+");
}
