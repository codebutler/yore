// The keys of slice 5's commands in every Wren editor — pure, bun-tested
// (keys.test.ts). One table: the menus show these hints (`formatShortcut`),
// and `codeKeyCommand` is what each editor binds (Scribe and Slide on the
// editor's key strokes, Wrench in its window keymap), so the two agree.
//
// Matched on the physical key where a modifier changes the character: ⌥⇧F
// types "Ï" on a Mac, but its code is still KeyF.

/** Quick Fix / Refactor at the caret (VS Code's Ctrl+.). */
export const CODE_ACTIONS_CHORD = "mod+.";
/** Format Document (VS Code's Shift+Alt+F). */
export const FORMAT_DOCUMENT_CHORD = "shift+alt+f";
/** Go to Symbol in Project (VS Code's Ctrl+T). */
export const GO_TO_SYMBOL_CHORD = "mod+t";
/** Go to Symbol in File (VS Code's Ctrl+Shift+O). */
export const GO_TO_FILE_SYMBOL_CHORD = "mod+shift+o";
/** Save now: formats first when Format on Save is on. */
export const SAVE_CHORD = "mod+s";

export type CodeKeyCommand =
  | "code-actions"
  | "format-document"
  | "go-to-symbol"
  | "go-to-file-symbol"
  | "save";

export interface CodeKey {
  readonly key: string;
  readonly code?: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

/** The command a key stroke means in a Wren editor, or null. */
export function codeKeyCommand(e: CodeKey): CodeKeyCommand | null {
  const mod = e.ctrl || e.meta;
  const letter = (code: string, key: string) => e.code === code || e.key.toLowerCase() === key;
  if (e.alt && e.shift && !mod && letter("KeyF", "f")) return "format-document";
  if (!mod || e.alt) return null;
  if (!e.shift && (e.code === "Period" || e.key === ".")) return "code-actions";
  if (!e.shift && letter("KeyT", "t")) return "go-to-symbol";
  if (e.shift && letter("KeyO", "o")) return "go-to-file-symbol";
  if (!e.shift && letter("KeyS", "s")) return "save";
  return null;
}
