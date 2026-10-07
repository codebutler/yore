import { editorKey, type EditorKeyboardPlatform } from "./editor-key.ts";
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
