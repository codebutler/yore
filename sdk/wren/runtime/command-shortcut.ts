// A form command's shortcut is a toolkit chord ("mod+s", "mod+shift+z",
// "ctrl+tab", "alt+f4", "f5"), the one spelling `Command.shortcut` takes:
// a project stores it, Properties shows it with `formatShortcut`, and the
// emitted Wren passes it to `Command.shortcut` unchanged. `parseShortcut`
// reads what a designer types in the Commands panel (Ctrl+S, ⌘S, Cmd+S,
// Control+S, Option+F4, ⇧⌘Z, F5) into that chord; `checkShortcut` is the rule
// a stored one must meet, and the project loader refuses a shortcut that
// breaks it rather than guessing what was meant.
//
// The rules, whichever way it is written: a function key may stand alone;
// anything else needs Ctrl, ⌘ or Alt, so a shortcut never takes a key the
// running form's text boxes and buttons need — and Alt without Ctrl or ⌘
// never goes with a letter, a digit or Space: Option types a character with
// those on a Mac (⌥S is ß), and Alt+S is `&Save`'s access key. Pure.

import { formatShortcut } from "../../gui/shortcuts.ts";

type Modifier = "mod" | "ctrl" | "meta" | "alt" | "shift";
const MODIFIER_ORDER: readonly Modifier[] = ["mod", "ctrl", "meta", "alt", "shift"];

/** Every named key a shortcut can use: its chord key (`KeyboardEvent.key`,
 *  lowercased; "space" for the space bar), then the other spellings a
 *  designer may type for it — the names and glyphs `formatShortcut` shows
 *  among them, so a shown shortcut reads back as itself. */
const NAMED_KEYS: readonly (readonly [chord: string, ...spellings: string[]])[] = [
  ["delete", "del", "⌦"],
  ["insert", "ins"],
  ["backspace", "bksp", "⌫"],
  ["home"],
  ["end"],
  ["pageup", "pgup"],
  ["pagedown", "pgdn"],
  ["arrowup", "up", "↑"],
  ["arrowdown", "down", "↓"],
  ["arrowleft", "left", "←"],
  ["arrowright", "right", "→"],
  ["space"],
  ["enter", "return", "↩"],
  ["escape", "esc", "⎋"],
  ["tab", "⇥"],
];

const CHORD_KEYS: ReadonlySet<string> = new Set(NAMED_KEYS.map(([chord]) => chord));
const KEY_BY_SPELLING: ReadonlyMap<string, string> = new Map(
  NAMED_KEYS.flatMap(([chord, ...spellings]) =>
    [chord, ...spellings].map((spelling) => [spelling, chord] as const),
  ),
);

/** A typed modifier's chord modifier. Ctrl (or Control, Cmd, ⌘) is `mod`,
 *  Ctrl or ⌘ by platform; the Mac's ⌃ is the Control key itself. */
const MODIFIER_BY_SPELLING: ReadonlyMap<string, Modifier> = new Map([
  ["ctrl", "mod"],
  ["control", "mod"],
  ["cmd", "mod"],
  ["command", "mod"],
  ["mod", "mod"],
  ["⌘", "mod"],
  ["⌃", "ctrl"],
  ["meta", "meta"],
  ["alt", "alt"],
  ["option", "alt"],
  ["opt", "alt"],
  ["⌥", "alt"],
  ["shift", "shift"],
  ["⇧", "shift"],
]);
const GLYPH_MODIFIERS = /^[⌃⌥⇧⌘]+/u;

/** A key as typed (`s`, `F5`, `PgDn`, `↑`), as its chord key, or null. */
function keyOf(part: string): string | null {
  const lower = part.toLowerCase();
  if (/^[a-z0-9]$/.test(lower)) return lower;
  const f = /^f([0-9]{1,2})$/.exec(lower);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return `f${String(Number(f[1]))}`;
  return KEY_BY_SPELLING.get(lower) ?? null;
}

/** A parsed shortcut, its modifiers and its chord key. */
interface Parts {
  readonly mods: ReadonlySet<Modifier>;
  readonly key: string;
}

function chordOf({ mods, key }: Parts): string {
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), key].join("+");
}

/** Whether Option (Alt) types a character with `key` on a Mac: a letter, a
 *  digit or Space. */
function optionTypes(key: string): boolean {
  return /^[a-z0-9]$/.test(key) || key === "space";
}

/** How a message writes shortcuts: as a designer types them, or as chords. */
interface Spelling {
  readonly show: (chord: string) => string;
  /** The modifiers a key needs, in this spelling. */
  readonly needs: string;
}

/** The rules every shortcut meets. Throws with the reason. */
function checkParts(parts: Parts, { show, needs }: Spelling): void {
  const { mods, key } = parts;
  const held = mods.has("mod") || mods.has("ctrl") || mods.has("meta");
  if (!/^f[0-9]+$/.test(key) && !held && !mods.has("alt"))
    throw new Error(
      `${show(chordOf(parts))} needs ${needs}: on its own it belongs to the window's controls.`,
    );
  if (mods.has("alt") && !held && optionTypes(key)) {
    const rest = new Set(mods);
    rest.delete("alt");
    const withMod = new Set(rest).add("mod");
    const withModAlt = new Set(withMod).add("alt");
    const what = key === "space" ? "Space" : /[0-9]/.test(key) ? "a digit" : "a letter";
    const access = key === "space" ? "" : `, and Alt with ${what} is a control's access key`;
    throw new Error(
      `${show(chordOf(parts))} can't be a shortcut: on a Mac, Option with ${what} types a character${access}. Use ${show(chordOf({ mods: withMod, key }))} or ${show(chordOf({ mods: withModAlt, key }))}.`,
    );
  }
}

/** Shortcuts as the designer types them off a Mac ("Ctrl+Shift+S"). */
const TYPED: Spelling = { show: (chord) => formatShortcut(chord, "other"), needs: "Ctrl or Alt" };
/** Shortcuts as chords, the way a project stores them. */
const CHORDS: Spelling = { show: (chord) => chord, needs: "mod, ctrl, meta or alt" };

/**
 * What a designer typed as a toolkit chord: "Ctrl+Shift+S", "⇧⌘S" and
 * "cmd+shift+s" are all "mod+shift+s"; "⌃Tab" is "ctrl+tab" (the Control key
 * itself); "Option+F4" is "alt+f4"; "F5" is "f5". A chord typed as a chord
 * ("mod+s") is itself. Throws with the reason when it is not a shortcut.
 */
export function parseShortcut(text: string): string {
  const tokens = text
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  // "Ctrl++" is not supported: a plus is not a key here.
  if (!tokens.length) throw new Error("Type a shortcut like Ctrl+S or F5.");
  const mods = new Set<Modifier>();
  let key: string | null = null;
  for (const token of tokens) {
    // Mac glyphs come without separators: "⇧⌘Z" is ⇧, ⌘ and Z.
    let rest = token;
    const glyphs = GLYPH_MODIFIERS.exec(rest)?.[0] ?? "";
    for (const glyph of glyphs) {
      const modifier = MODIFIER_BY_SPELLING.get(glyph);
      if (!modifier) throw new Error(`Unknown shortcut modifier: ${glyph}`);
      mods.add(modifier);
    }
    rest = rest.slice(glyphs.length);
    if (!rest) continue;
    const mod = MODIFIER_BY_SPELLING.get(rest.toLowerCase());
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (key !== null) throw new Error(`"${text}" names two keys; a shortcut has one.`);
    key = keyOf(rest);
    if (key === null) throw new Error(`"${rest}" is not a key a shortcut can use.`);
  }
  if (key === null) throw new Error(`"${text}" has no key, only modifiers.`);
  checkParts({ mods, key }, TYPED);
  return chordOf({ mods, key });
}

/**
 * Checks a stored shortcut: it must be a toolkit chord (lowercase
 * modifiers `mod`, `ctrl`, `meta`, `alt`, `shift`, then one key) that meets
 * the rules above. Returns it in the one canonical order ("shift+mod+s" is
 * "mod+shift+s", a repeated modifier once), so two spellings of a chord
 * compare equal. Throws with the reason, naming the chord to write when it
 * is a shortcut spelled another way ("Ctrl+S" → mod+s).
 */
export function checkShortcut(chord: string): string {
  const parts = chord.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set<Modifier>();
  let isChord = parts.every((p) => {
    const mod = MODIFIER_ORDER.find((m) => m === p);
    if (mod && !mods.has(mod)) mods.add(mod);
    return !!mod;
  });
  isChord &&=
    /^[a-z0-9]$/.test(key) ||
    (/^f([0-9]{1,2})$/.test(key) && Number(key.slice(1)) >= 1 && Number(key.slice(1)) <= 24) ||
    CHORD_KEYS.has(key);
  if (!isChord) {
    let instead: string | null = null;
    try {
      instead = parseShortcut(chord);
    } catch {
      // Not a shortcut in any spelling: say what a chord is.
    }
    throw new Error(
      instead
        ? `"${chord}" is not a chord: write ${instead}.`
        : `"${chord}" is not a chord: write modifiers (mod, ctrl, meta, alt, shift) and one key, like mod+s or f5.`,
    );
  }
  checkParts({ mods, key }, CHORDS);
  return chordOf({ mods, key });
}
