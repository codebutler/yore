import type { RichDocumentSnapshot } from "./document.ts";
import { richSelectionContext } from "./selection-context.ts";
import type { OffsetMapOpts } from "../../../platform/text-offsets.ts";
import {
  resolveRichDecoration as resolve,
  type RichDecorationFormatState,
} from "../../../platform/renderer/rich-text-decoration.ts";
import type { RichTypingFont } from "../../../platform/renderer/rich-text-style.ts";

export type { RichDecorationFormatState } from "../../../platform/renderer/rich-text-decoration.ts";
const unknown: RichDecorationFormatState = Object.freeze({ underline: null, strikeThrough: null });
const initial: RichDecorationFormatState = Object.freeze({
  underline: false,
  strikeThrough: false,
});

/** Selection-start decoration state, including propagated ancestor lines and
 * explicit caret overrides. Unknown CSS is never reported as an inactive mark. */
export function richDecorationFormatState(
  document: RichDocumentSnapshot,
  typing: RichTypingFont = {},
  options: OffsetMapOpts = {},
): RichDecorationFormatState {
  const collapsed = document.selection.anchor === document.selection.focus;
  const state = richSelectionContext(document, initial, unknown, resolve, options);
  return Object.freeze({
    underline: (collapsed ? typing.underline : undefined) ?? state.underline,
    strikeThrough: (collapsed ? typing.strikeThrough : undefined) ?? state.strikeThrough,
  });
}
