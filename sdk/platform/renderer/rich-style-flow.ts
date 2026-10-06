import { resolveRichParagraphAttributes, type RichParagraphContext } from "./rich-text-style.ts";
import { resolveRichForeground, type RichForegroundEnvironment } from "./rich-foreground.ts";
import { normalizeRichTextColor } from "./rich-text-color-value.ts";
import type { ThemeColor } from "./types.ts";
import { richBlockFlow, type RichBlockFlow } from "./rich-block-flow.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import {
  resolveRichElementTypography,
  type RichTypography,
  type RichTypographyEnvironment,
} from "./rich-text-typography.ts";

export interface RichComputedStyle extends RichTypography {
  readonly foreground: ThemeColor;
  readonly paragraph: RichParagraphContext;
}
export interface RichStyleEnvironment extends RichTypographyEnvironment {
  foreground(node: RichTextTreeNode, parent: RichComputedStyle): RichForegroundEnvironment;
}

export interface RichStyleRun {
  readonly kind: "text" | "break" | "embed";
  readonly node: RichTextTreeNode;
  readonly path: readonly number[];
  readonly start: number;
  readonly end: number;
  readonly computed: RichComputedStyle;
}
export type RichStyleFlow =
  | (Omit<Extract<RichBlockFlow, { kind: "block" }>, "children"> & {
      readonly computed: RichComputedStyle;
      readonly children: readonly RichStyleFlow[];
    })
  | (Extract<RichBlockFlow, { kind: "paragraph" }> & {
      readonly computed: RichComputedStyle;
      readonly runs: readonly RichStyleRun[];
    });

/** Compile inherited font and foreground context over the same admitted tree used by editing.
 * Retain blocks and atomic runs: this does not authorize flattening list/table
 * layout or drawing object-replacement characters in place of real embeds. */
export function richStyleFlow(
  root: RichTextTreeNode,
  initial: RichComputedStyle,
  host: RichStyleEnvironment,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichStyleFlow {
  const inherit = (node: RichTextTreeNode, parent: RichComputedStyle) =>
    node.nodeType === 1
      ? Object.freeze({
          ...resolveRichElementTypography(parent, node, host),
          foreground: resolveRichForeground(parent.foreground, node, host.foreground(node, parent)),
          paragraph: resolveRichParagraphAttributes(parent.paragraph, node.attributes),
        })
      : parent;
  const compile = (
    flow: RichBlockFlow,
    container: RichTextTreeNode,
    parent: RichComputedStyle,
  ): RichStyleFlow => {
    if (flow.kind === "block") {
      const computed = inherit(flow.node, parent);
      return Object.freeze({
        ...flow,
        computed,
        children: Object.freeze(flow.children.map((child) => compile(child, flow.node, computed))),
      });
    }
    const runs: RichStyleRun[] = [];
    const visit = (
      node: RichTextTreeNode,
      path: readonly number[],
      before: number,
      after: number,
      inherited: RichComputedStyle,
    ): void => {
      if (node.nodeType === 8) return;
      const computed = inherit(node, inherited);
      const embed = isEmbed(node);
      const br = node.namespace === "http://www.w3.org/1999/xhtml" && node.tagName === "BR";
      if (embed || br || node.nodeType === 3) {
        if (after > before)
          runs.push(
            Object.freeze({
              kind: embed ? "embed" : br ? "break" : "text",
              node,
              path: Object.freeze([...path]),
              start: before,
              end: after,
              computed,
            }),
          );
        return;
      }
      node.childNodes.forEach((child, index) =>
        visit(
          child,
          [...path, index],
          flow.source.offset({ path, offset: index }),
          flow.source.offset({ path, offset: index + 1 }),
          computed,
        ),
      );
    };
    for (let index = flow.from; index < flow.to; index++)
      visit(
        container.childNodes[index],
        [...flow.path, index],
        flow.source.offset({ path: flow.path, offset: index }),
        flow.source.offset({ path: flow.path, offset: index + 1 }),
        parent,
      );
    return Object.freeze({ ...flow, computed: parent, runs: Object.freeze(runs) });
  };
  const captured = Object.freeze({
    ...initial,
    foreground: normalizeRichTextColor(initial.foreground),
    paragraph: Object.freeze({ ...initial.paragraph }),
    families: Object.freeze(initial.families.map((family) => Object.freeze({ ...family }))),
    lineHeight:
      typeof initial.lineHeight === "object"
        ? Object.freeze({ ...initial.lineHeight })
        : initial.lineHeight,
  });
  return compile(richBlockFlow(root, isEmbed), root, captured);
}
