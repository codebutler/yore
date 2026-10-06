import { richBlockFlow, type RichBlockFlow } from "./rich-block-flow.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import {
  resolveRichElementTypography,
  type RichTypography,
  type RichTypographyEnvironment,
} from "./rich-text-typography.ts";

export interface RichTypographyRun {
  readonly kind: "text" | "break" | "embed";
  readonly node: RichTextTreeNode;
  readonly path: readonly number[];
  readonly start: number;
  readonly end: number;
  readonly typography: RichTypography;
}
export type RichTypographyFlow =
  | (Omit<Extract<RichBlockFlow, { kind: "block" }>, "children"> & {
      readonly typography: RichTypography;
      readonly children: readonly RichTypographyFlow[];
    })
  | (Extract<RichBlockFlow, { kind: "paragraph" }> & {
      readonly typography: RichTypography;
      readonly runs: readonly RichTypographyRun[];
    });

/** Compile inherited font context over the same admitted tree used by editing.
 * Retain blocks and atomic runs: this does not authorize flattening list/table
 * layout or drawing object-replacement characters in place of real embeds. */
export function richTypographyFlow(
  root: RichTextTreeNode,
  initial: RichTypography,
  host: RichTypographyEnvironment,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichTypographyFlow {
  const inherit = (node: RichTextTreeNode, parent: RichTypography) =>
    node.nodeType === 1 ? resolveRichElementTypography(parent, node, host) : parent;
  const compile = (
    flow: RichBlockFlow,
    container: RichTextTreeNode,
    parent: RichTypography,
  ): RichTypographyFlow => {
    if (flow.kind === "block") {
      const typography = inherit(flow.node, parent);
      return Object.freeze({
        ...flow,
        typography,
        children: Object.freeze(
          flow.children.map((child) => compile(child, flow.node, typography)),
        ),
      });
    }
    const runs: RichTypographyRun[] = [];
    const visit = (
      node: RichTextTreeNode,
      path: readonly number[],
      before: number,
      after: number,
      inherited: RichTypography,
    ): void => {
      if (node.nodeType === 8) return;
      const typography = inherit(node, inherited);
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
              typography,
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
          typography,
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
    return Object.freeze({ ...flow, typography: parent, runs: Object.freeze(runs) });
  };
  const captured = Object.freeze({
    ...initial,
    families: Object.freeze(initial.families.map((family) => Object.freeze({ ...family }))),
    lineHeight:
      typeof initial.lineHeight === "object"
        ? Object.freeze({ ...initial.lineHeight })
        : initial.lineHeight,
  });
  return compile(richBlockFlow(root, isEmbed), root, captured);
}
