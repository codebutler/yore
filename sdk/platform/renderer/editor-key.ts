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
