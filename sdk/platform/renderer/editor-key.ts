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

/** Whether a code editor's session acts on a key as it is pressed: its
 *  commands, the editing chords and Ctrl's Emacs keys on a Mac. Every branch
 *  for a key in `TextEditingSession` is here (`editor-key-session.test.ts`
 *  presses them all), so a host can tell which keys it must not hold back:
 *  the session cannot take one later. */
export function editorActsOn(
  key: string,
  modifiers: EventModifiers,
  platform: EditorKeyboardPlatform,
): boolean {
  if (editorClipboardChord(key, modifiers, platform)) return true;
  const { key: named, modifiers: m } = editorKey(key, modifiers, platform);
  if (named !== key) return true;
  if (/^(?:Enter|Tab|Backspace|Delete|Home|End|Page(?:Up|Down)|Arrow\w+|F3)$/.test(key))
    return true;
  if (m.ctrl && key === " ") return true;
  const mac = platform === "mac";
  const lower = key.toLowerCase();
  const only = (wanted: Partial<EventModifiers>) =>
    m.ctrl === (wanted.ctrl ?? false) &&
    m.meta === (wanted.meta ?? false) &&
    m.alt === (wanted.alt ?? false) &&
    m.shift === (wanted.shift ?? false);
  if (lower === "m" && only(mac ? { alt: true, shift: true } : { ctrl: true })) return true;
  if (lower === "a" && only({ alt: true, shift: true })) return true;
  if (lower === "l" && only(mac ? { ctrl: true } : { alt: true })) return true;
  if (mac && m.ctrl && !m.meta && !m.alt && (lower === "o" || lower === "t")) return true;
  if (lower === "u")
    return mac ? m.meta && !m.ctrl && !m.alt : !m.meta && !m.shift && m.ctrl !== m.alt;
  if (!editorPrimaryModifier(m, platform)) return false;
  if ("afgzyd/[]".includes(lower) && lower.length === 1) return true;
  if (lower === "i") return !m.alt && !m.shift;
  if (lower === "k" || lower === "l") return m.shift;
  return (key === "\\" && m.alt !== m.shift) || (key === "|" && m.shift && !m.alt);
}
