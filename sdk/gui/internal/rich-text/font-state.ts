import type { RichDocumentSnapshot } from "./document.ts";
import { richSelectionPoints } from "./selection.ts";
import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import {
  initialRichFontEmphasis,
  richFontMarkActive,
  type RichTypingFont,
  resolveRichElementFontEmphasis,
  type RichFontEmphasis,
} from "../../../platform/renderer/rich-text-style.ts";
import type { RichTextTreePoint } from "../../../platform/renderer/rich-text-contract.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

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

/** Resolve the ancestry of an exact insertion boundary, including an empty
 * inline wrapper or table cell that has no font run. This is inherited font
 * state, not a browser queryCommandState approximation: a container boundary
 * uses that container, not an arbitrarily chosen neighboring text leaf.
 * The document owner resolves selection affinity before calling this helper. */
export function richFontAtPoint(
  root: RichHtmlNode,
  point: RichTextTreePoint,
  options: OffsetMapOpts = {},
): RichFontEmphasis {
  resolveRichTreePoint(root, point);
  let node = root;
  let state = initialRichFontEmphasis;
  const inherit = (): void => {
    if (options.isEmbed?.(node)) throw new Error("Rich font boundary is inside atomic content");
    if (node.nodeType === 1 || node.nodeType === 11)
      state = resolveRichElementFontEmphasis(state, node);
  };
  inherit();
  for (const index of point.path) {
    const child = node.childNodes[index];
    if (!child) throw new Error("Rich font boundary path is invalid");
    node = child;
    inherit();
  }
  if (node.nodeType === 8) throw new Error("Rich font boundary is inside a comment");
  return state;
}

export interface RichFontFormatState {
  readonly bold: boolean | null;
  readonly italic: boolean | null;
}

/** Selection-start emphasis and caret overrides share one query for commands
 * and toolbar presentation. Null means unresolved or noneditable context. */
export function richFontFormatState(
  document: RichDocumentSnapshot,
  typingFont: RichTypingFont = {},
  options: OffsetMapOpts = {},
): RichFontFormatState {
  const { anchor, focus } = document.selection;
  const collapsed = anchor === focus;
  const points =
    document.treeSelection ?? richSelectionPoints(document.root, document.selection, options);
  const point = anchor <= focus ? points.anchor : points.focus;
  const run = collapsed
    ? undefined
    : richFontRuns(document.root, options).find(
        (run) => run.to > Math.min(anchor, focus) && run.from < Math.max(anchor, focus),
      );
  let font: RichFontEmphasis | undefined = run;
  if (!font) {
    const target = resolveRichTreePoint(document.root, point);
    let node = document.root;
    let atomic = !!options.isEmbed?.(node);
    for (const index of point.path) {
      const child = node.childNodes[index];
      if (!child) throw new Error("Rich font boundary path is invalid");
      node = child;
      atomic ||= !!options.isEmbed?.(node);
    }
    if (!atomic && target.nodeType !== 8) font = richFontAtPoint(document.root, point, options);
  }
  return Object.freeze({
    bold:
      (collapsed ? typingFont.bold : undefined) ?? (font ? richFontMarkActive(font, "bold") : null),
    italic:
      (collapsed ? typingFont.italic : undefined) ??
      (font ? richFontMarkActive(font, "italic") : null),
  });
}
