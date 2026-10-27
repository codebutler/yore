// The stored spelling of a form command's shortcut (a Wren form's
// `commands:`, the Commands panel, `Command.shortcut` set from Wren): what a
// designer or program types, normalized ("ctrl+s" → "Ctrl+S"). The runtime
// turns it into a toolkit chord (run-commands.ts). A function key may stand
// alone; anything else needs Ctrl or Alt, so a shortcut never takes a key the
// running form's text boxes and buttons need. Pure.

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
