import type { EventModifiers } from "./types.ts";

export type EditorKeyboardPlatform = "mac" | "other";

export function editorPrimaryModifier(
  modifiers: EventModifiers,
  platform?: EditorKeyboardPlatform,
) {
  return platform === "mac"
    ? modifiers.meta
    : platform === "other"
      ? modifiers.ctrl
      : modifiers.meta || modifiers.ctrl;
}

/** Whether a key press is Windows' AltGr: Ctrl+Alt without ⌘ off a Mac,
 *  which types a character (AltGr+B is "{" on a Hungarian keyboard), not a
 *  chord. A Mac has no AltGr, so there Ctrl+Alt is a chord. */
export function editorAltGr(modifiers: EventModifiers, platform?: EditorKeyboardPlatform) {
  return modifiers.ctrl && modifiers.alt && !modifiers.meta && platform !== "mac";
}

const graphemes = new Intl.Segmenter();
/** Whether a key types its character: one character (a key name such as
 *  "Enter" is longer), with no Ctrl or Meta (a command chord), and Alt only
 *  on a Mac (Option types a character there; elsewhere Alt+letter types
 *  nothing) — except AltGr, Ctrl+Alt off a Mac, which types `{ } [ ] \ @ |`
 *  on many European layouts. */
export function editorTypesText(
  key: string,
  modifiers: EventModifiers,
  platform?: EditorKeyboardPlatform,
): boolean {
  if (!key) return false;
  if (
    !editorAltGr(modifiers, platform) &&
    (modifiers.ctrl || modifiers.meta || (modifiers.alt && platform !== "mac"))
  )
    return false;
  const first = graphemes.segment(key)[Symbol.iterator]().next();
  return !first.done && first.value.segment === key;
}

export type EditorClipboardAction = "copy" | "cut" | "paste";

/** The clipboard chord a key press is, if any: the platform's primary
 *  modifier (Cmd on a Mac, Ctrl elsewhere) with C, X or V, Shift allowed
 *  (Ctrl+Shift+V pastes too), Alt not (Ctrl+Alt is AltGr on Windows). The
 *  one recognizer every text editor shares — the editing session for keys it
 *  executes, and hosts that leave the chord to the browser's own clipboard
 *  event. */
export function editorClipboardChord(
  key: string,
  modifiers: EventModifiers,
  platform?: EditorKeyboardPlatform,
): EditorClipboardAction | null {
  if (!editorPrimaryModifier(modifiers, platform) || modifiers.alt) return null;
  const lower = key.toLowerCase();
  return lower === "c" ? "copy" : lower === "x" ? "cut" : lower === "v" ? "paste" : null;
}

/** Shared interpretation of platform text-navigation aliases. Hosts use the
 * resulting key only to obtain geometry; the session executes the operation. */
export function editorKey(
  key: string,
  modifiers: EventModifiers,
  platform?: EditorKeyboardPlatform,
) {
  let logicalLine = false,
    deleteLineEnd = false;
  if (platform === "mac" && modifiers.ctrl && !modifiers.meta) {
    const lower = key.toLowerCase();
    const alias: Record<string, string> = {
      b: "ArrowLeft",
      f: "ArrowRight",
      p: "ArrowUp",
      n: "ArrowDown",
      a: "Home",
      e: "End",
      d: "Delete",
      h: "Backspace",
      k: "Delete",
      v: "PageDown",
      arrowup: "PageUp",
      arrowdown: "PageDown",
    };
    if (alias[lower] && (!modifiers.alt || lower === "h")) {
      key = alias[lower];
      logicalLine = lower === "a" || lower === "e";
      deleteLineEnd = lower === "k";
      modifiers = { ...modifiers, ctrl: false };
    }
  }
  return { key, modifiers, logicalLine, deleteLineEnd };
}
