import { editorKey, editorPrimaryModifier, type EditorKeyboardPlatform } from "./editor-key.ts";
import type { RichEditingInput } from "./rich-editing-contract.ts";
import type { EventModifiers } from "./types.ts";

export interface RichEditorNavigation {
  readonly direction: "left" | "right" | "backward" | "forward";
  readonly extend: boolean;
  readonly granularity:
    | "character"
    | "word"
    | "line"
    | "lineboundary"
    | "paragraphboundary"
    | "documentboundary";
}

/** Shared rich navigation intent; each host supplies geometry for this intent,
 * and the existing editing owner admits the resulting tree selection. */
export function richEditorNavigation(
  key: string,
  modifiers: EventModifiers,
  platform: EditorKeyboardPlatform,
): RichEditorNavigation | null {
  const normalized = editorKey(key, modifiers, platform);
  ({ key, modifiers } = normalized);
  const extend = modifiers.shift;
  if (
    (key === "ArrowLeft" || key === "ArrowRight") &&
    !(modifiers.ctrl && platform === "mac") &&
    !(modifiers.meta && platform === "other") &&
    !(modifiers.alt && platform === "other") &&
    !(modifiers.meta && modifiers.alt)
  )
    return {
      direction: key === "ArrowRight" ? "right" : "left",
      extend,
      granularity: modifiers.meta
        ? "lineboundary"
        : modifiers.alt || modifiers.ctrl
          ? "word"
          : "character",
    };
  if (
    (key === "ArrowUp" || key === "ArrowDown") &&
    !(modifiers.ctrl && platform === "mac") &&
    !(modifiers.meta && platform === "other") &&
    !(modifiers.alt && platform === "other") &&
    !(modifiers.meta && modifiers.alt)
  )
    return {
      direction: key === "ArrowDown" ? "forward" : "backward",
      extend,
      granularity: modifiers.meta
        ? "documentboundary"
        : modifiers.alt || modifiers.ctrl
          ? "paragraphboundary"
          : "line",
    };
  if ((key === "Home" || key === "End") && !modifiers.alt && !modifiers.meta)
    return {
      direction: key === "End" ? "forward" : "backward",
      extend,
      granularity:
        !normalized.logicalLine && (platform === "mac" || modifiers.ctrl)
          ? "documentboundary"
          : "lineboundary",
    };
  return null;
}

/** Editing keys every host interprets the same way: the command the shared
 * owner receives, `select-all`, or null for a key that is not an editing key
 * here. Undo and redo are listed so a host without an application history
 * (Page during a live share) still undoes; an application that handles them
 * prevents the key before this is consulted. */
export type RichEditorKeyCommand =
  | Extract<RichEditingInput, { type: "delete" | "break" | "undo" | "redo" }>
  | { readonly type: "select-all" };

export function richEditorKeyCommand(
  key: string,
  modifiers: EventModifiers,
  platform: EditorKeyboardPlatform,
): RichEditorKeyCommand | null {
  const primary = editorPrimaryModifier(modifiers, platform) && !modifiers.alt;
  const lower = key.toLowerCase();
  if (primary && lower === "a") return { type: "select-all" };
  if (primary && lower === "z") return { type: modifiers.shift ? "redo" : "undo" };
  if (platform === "other" && modifiers.ctrl && !modifiers.alt && !modifiers.shift && lower === "y")
    return { type: "redo" };
  const plain = !modifiers.ctrl && !modifiers.meta && !modifiers.alt;
  if ((key === "Backspace" || key === "Delete") && plain)
    return { type: "delete", direction: key === "Backspace" ? -1 : 1 };
  if (key === "Enter" && plain)
    return { type: "break", kind: modifiers.shift ? "line" : "paragraph" };
  return null;
}
