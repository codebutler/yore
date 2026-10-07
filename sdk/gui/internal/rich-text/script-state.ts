import type { RichDocumentSnapshot } from "./document.ts";
import { richSelectionContext } from "./selection-context.ts";
import type { OffsetMapOpts } from "../../../platform/text-offsets.ts";
import type { RichTypingFont } from "../../../platform/renderer/rich-text-style.ts";
import {
  resolveRichScript,
  type RichScriptState,
} from "../../../platform/renderer/rich-text-script.ts";
export interface RichScriptFormatState {
  readonly subscript: boolean | null;
  readonly superscript: boolean | null;
}
export function richScriptFormatState(
  document: RichDocumentSnapshot,
  typing: RichTypingFont = {},
  options: OffsetMapOpts = {},
): RichScriptFormatState {
  const state = richSelectionContext<RichScriptState>(
    document,
    "baseline",
    null,
    resolveRichScript,
    options,
  );
  const collapsed = document.selection.anchor === document.selection.focus;
  return Object.freeze({
    subscript:
      (collapsed ? typing.subscript : undefined) ?? (state === null ? null : state === "subscript"),
    superscript:
      (collapsed ? typing.superscript : undefined) ??
      (state === null ? null : state === "superscript"),
  });
}
