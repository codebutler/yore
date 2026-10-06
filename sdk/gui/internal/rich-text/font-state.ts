import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import {
  initialRichFontEmphasis,
  resolveRichElementFontEmphasis,
  type RichFontEmphasis,
} from "../../../platform/renderer/rich-text-style.ts";
import type { RichHtmlNode } from "./html.ts";

export interface RichFontRun extends RichFontEmphasis {
  readonly from: number;
  readonly to: number;
}
/** Word-processor weight/style projection in the existing UTF-16 offset space.
 * This reads the shared tree, not a browser's computed style. Unknown values stay
 * null for admission/query handling; callers must not paint them as normal. */
export function richFontRuns(
  root: RichHtmlNode,
  options: OffsetMapOpts = {},
): readonly RichFontRun[] {
  const map = buildOffsetMap(root, options);
  const runs: RichFontRun[] = [];
  const visit = (node: RichHtmlNode, parent: RichFontEmphasis): void => {
    if (node.nodeType === 3) {
      const span = map.spanOf(node);
      if (span && span.end > span.start)
        runs.push(Object.freeze({ ...parent, from: span.start, to: span.end }));
      return;
    }
    if ((node.nodeType !== 1 && node.nodeType !== 11) || options.isEmbed?.(node)) return;
    const state = resolveRichElementFontEmphasis(parent, node);
    for (const child of node.childNodes) visit(child, state);
  };
  visit(root, initialRichFontEmphasis);
  return Object.freeze(runs);
}
