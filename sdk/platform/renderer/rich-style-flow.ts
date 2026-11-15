import { resolveRichParagraphAttributes, type RichParagraphContext } from "./rich-text-style.ts";
import { resolveRichForeground, type RichForegroundEnvironment } from "./rich-foreground.ts";
import { normalizeRichTextColor } from "./rich-text-color-value.ts";
import type { ThemeColor } from "./types.ts";
import { richBlockFlow, type RichBlockFlow } from "./rich-block-flow.ts";
import { RICH_TEXT_PAINT, resolveRichTextPaint, type RichTextPaint } from "./rich-text-paint.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import {
  resolveRichElementTypography,
  type RichTypography,
  type RichTypographyEnvironment,
} from "./rich-text-typography.ts";

export interface RichComputedStyle extends RichTypography {
  readonly foreground: ThemeColor;
  readonly paragraph: RichParagraphContext;
  /** Run paint: decorations, inline highlight, baseline, spacing, white space. */
  readonly text: RichTextPaint;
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
  initial: Omit<RichComputedStyle, "text"> & { readonly text?: RichTextPaint },
  host: RichStyleEnvironment,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichStyleFlow {
  const inherit = (node: RichTextTreeNode, parent: RichComputedStyle, block: boolean) => {
    if (node.nodeType !== 1) return parent;
    const colors = host.foreground(node, parent);
    const foreground = resolveRichForeground(parent.foreground, node, colors);
    return Object.freeze({
      ...resolveRichElementTypography(parent, node, host),
      foreground,
      // A header cell is centred by the user agent (`th { text-align:
      // -internal-center }`) unless it says otherwise.
      paragraph: resolveRichParagraphAttributes(
        node.tagName === "TH" && node.namespace === "http://www.w3.org/1999/xhtml"
          ? { ...parent.paragraph, alignment: "center" }
          : parent.paragraph,
        node.attributes,
      ),
      text: resolveRichTextPaint(parent.text, node, {
        foreground,
        parentSize: parent.size,
        block,
        css: (value) => colors.css(value),
      }),
    });
  };
  const compile = (
    flow: RichBlockFlow,
    container: RichTextTreeNode,
    parent: RichComputedStyle,
  ): RichStyleFlow => {
    if (flow.kind === "block") {
      const computed = inherit(flow.node, parent, true);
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
      // An embed's own style is its box's (inline-block, middle, a float):
      // the art inherits nothing it draws from the text around it.
      const computed = isEmbed(node) ? inherited : inherit(node, inherited, false);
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
      node.childNodes.forEach((child, index) => {
        visit(
          child,
          [...path, index],
          flow.source.offset({ path, offset: index }),
          flow.source.offset({ path, offset: index + 1 }),
          computed,
        );
      });
    };
    for (let index = flow.from; index < flow.to; index++) {
      const child = container.childNodes[index];
      if (!child) throw new RangeError(`Rich style child ${String(index)} is out of range`);
      visit(
        child,
        [...flow.path, index],
        flow.source.offset({ path: flow.path, offset: index }),
        flow.source.offset({ path: flow.path, offset: index + 1 }),
        parent,
      );
    }
    return Object.freeze({ ...flow, computed: parent, runs: Object.freeze(runs) });
  };
  const captured: RichComputedStyle = Object.freeze({
    ...initial,
    text: initial.text ?? RICH_TEXT_PAINT,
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
