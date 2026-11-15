import type { RichDocumentSnapshot } from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { richSelectionPoints } from "./selection.ts";
import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";

/** Resolve the first selected text or exact caret ancestry, excluding embeds. */
export function richSelectionContext<Context>(
  document: RichDocumentSnapshot,
  initial: Context,
  unknown: Context,
  resolve: (parent: Context, node: RichHtmlNode) => Context,
  options: OffsetMapOpts = {},
): Context {
  const { anchor, focus } = document.selection;
  let state: Context | undefined;
  if (anchor !== focus) {
    const map = buildOffsetMap(document.root, options);
    const from = Math.min(anchor, focus),
      to = Math.max(anchor, focus);
    const visit = (node: RichHtmlNode, parent: Context): void => {
      if (state !== undefined || options.isEmbed?.(node)) return;
      const context = resolve(parent, node);
      if (node.nodeType === 3) {
        const span = map.spanOf(node);
        if (span && span.start < to && span.end > from) state = context;
      } else for (const child of node.childNodes) visit(child, context);
    };
    visit(document.root, initial);
  }
  if (state === undefined) {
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
      const child = node.childNodes[index];
      if (!child) throw new Error("Rich selection context path is invalid");
      node = child;
      state = resolve(state, node);
    }
    if (options.isEmbed?.(node) || node.nodeType === 8) state = unknown;
  }
  return state;
}
