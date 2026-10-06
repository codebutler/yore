import type { RichDocumentSnapshot } from "./document.ts";
import type { RichHtmlNode } from "./html.ts";
import { richSelectionPoints } from "./selection.ts";
import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import {
  resolveRichDecoration as resolve,
  type RichDecorationFormatState,
} from "../../../platform/renderer/rich-text-decoration.ts";
import type { RichTypingFont } from "../../../platform/renderer/rich-text-style.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";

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
  const { anchor, focus } = document.selection;
  const collapsed = anchor === focus;
  let state: RichDecorationFormatState | undefined;
  if (!collapsed) {
    const map = buildOffsetMap(document.root, options);
    const from = Math.min(anchor, focus),
      to = Math.max(anchor, focus);
    const visit = (node: RichHtmlNode, parent: RichDecorationFormatState): void => {
      if (state || options.isEmbed?.(node)) return;
      const context = resolve(parent, node);
      if (node.nodeType === 3) {
        const span = map.spanOf(node);
        if (span && span.start < to && span.end > from) state = context;
      } else for (const child of node.childNodes) visit(child, context);
    };
    visit(document.root, initial);
  }
  if (!state) {
    const points =
      document.treeSelection ?? richSelectionPoints(document.root, document.selection, options);
    const point = anchor <= focus ? points.anchor : points.focus;
    resolveRichTreePoint(document.root, point);
    let node = document.root;
    state = resolve(initial, node);
    for (const index of point.path) {
      if (options.isEmbed?.(node)) {
        state = unknown;
        break;
      }
      node = node.childNodes[index];
      state = resolve(state, node);
    }
    if (options.isEmbed?.(node) || node.nodeType === 8) state = unknown;
  }
  return Object.freeze({
    underline: (collapsed ? typing.underline : undefined) ?? state.underline,
    strikeThrough: (collapsed ? typing.strikeThrough : undefined) ?? state.strikeThrough,
  });
}
