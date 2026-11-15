import { requiredValue as checkedInvariant } from "./required-value.ts";
// sdk/platform/text-offsets.ts — the DOM↔offset mapping leaf (#627 Phase 5
// stage 2, ticket #862; design: docs/superpowers/specs/2026-08-12-627-phase5-
// text-input.md, Decision 2).
//
// Decision 2 says a position in a rich-text document is an INTEGER OFFSET into
// a platform-defined flat text space — never a `Node`, a `Range`, or an opaque
// token. This module owns that space, and it owns it as PURE LOGIC: it is
// written against a minimal structural node view (`{ nodeType, data?, tagName?,
// childNodes? }`), the same trick `apps/burst/render.ts` uses for `SvgEl`, so it is testable
// under `bun test` with plain objects and has real unit tests BEFORE it has a
// consumer. `rich-text.ts` feeds it real DOM nodes — which satisfy the view
// structurally — with no adapter at all.
//
// The space, verbatim from the design doc:
//
//   The text is the concatenation, in document order, of every text node's
//   data inside the editor, where each `<br>` and each block-element boundary
//   contributes exactly one "\n" and each atomic embed (an element matched by
//   the surface's EMBED RECOGNIZER — a FancyText `<svg>`, a clipart `<img>`)
//   contributes exactly one "￼" (OBJECT REPLACEMENT CHARACTER). Offsets
//   index that string in UTF-16 code units.
//
// Two properties of the decision are load-bearing here:
//
//  1. **The space is the platform's own.** It is NEVER required to agree with
//     the serialized HTML — no caller may index markup with one of these
//     offsets. That kills offset/serialized-form drift by construction.
//  2. **Embeds are RECOGNIZED, not re-marked.** The recognizer is injected
//     (`isEmbed`), so a document saved before this code existed keeps its
//     embeds. Nothing here writes an attribute, ever.
//
// "Exactly one \n per block boundary" is implemented with a de-duplicating
// guard: a block's closing newline is emitted only when the text so far is
// non-empty and does not already end in "\n". Without it `<ul><li>a</li></ul>`
// would emit two (one for the `li`, one for the `ul`) and every offset after a
// nested block would drift from what the reader sees.

/** OBJECT REPLACEMENT CHARACTER — one atomic embed's footprint in the space. */
export const EMBED_CHAR = "￼";

/** The structural slice of a DOM node this module reads. A real `Text` /
 *  `Element` satisfies it as-is; a test satisfies it with an object literal. */
export interface OffsetNode {
  /** 1 = element, 3 = text. Anything else is skipped (comments, etc.). */
  readonly nodeType: number;
  /** Text nodes only — the character data. */
  readonly data?: string;
  /** Elements only — UPPERCASE for HTML elements, as the DOM reports it. */
  readonly tagName?: string;
  readonly childNodes?: ArrayLike<OffsetNode>;
}

/** A resolved position, in the shape a DOM `Range` boundary takes: a text node
 *  plus a character offset, or an element plus a CHILD INDEX. */
export interface OffsetPoint {
  readonly node: OffsetNode;
  readonly offset: number;
}

/** One recognized atomic embed and where it sits in the space. */
export interface OffsetEmbed {
  readonly node: OffsetNode;
  readonly start: number;
}

export interface OffsetMapOpts {
  /** The embed recognizer. Returning true makes the element atomic: it
   *  contributes exactly one `EMBED_CHAR` and is NOT descended into. */
  isEmbed?: (node: OffsetNode) => boolean;
  /** Override the block-element set (tag names, uppercase). Defaults to
   *  `BLOCK_TAGS`. */
  isBlock?: (tagName: string) => boolean;
}

/** Tag names treated as block boundaries. Uppercase, matching `Element.tagName`
 *  for HTML elements. */
export const BLOCK_TAGS: ReadonlySet<string> = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CENTER",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TD",
  "TH",
  "TR",
  "UL",
]);

// A leaf is one indivisible contribution to the space. `text` leaves map an
// offset to a character position inside a text node; `atomic` leaves (a <br>,
// a block's closing newline, an embed) occupy one slot each and resolve to a
// point in the PARENT, before or after the node.
interface Leaf {
  readonly kind: "text" | "atomic";
  readonly node: OffsetNode;
  readonly parent: OffsetNode;
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

export interface OffsetMap {
  /** The flat text space (`RichTextSurface.getText()`'s authority). */
  readonly text: string;
  /** `text.length`. */
  readonly length: number;
  /** Resolve an offset to a DOM-range boundary point. `bias` decides which
   *  side of a leaf boundary wins: "start" prefers the following leaf (a range
   *  START), "end" prefers the preceding one (a range END). */
  pointAt(offset: number, bias?: "start" | "end"): OffsetPoint;
  /** The inverse: a (container, offset) boundary point → an offset, or null
   *  when the container is outside the mapped root. */
  offsetOf(node: OffsetNode, offset: number): number | null;
  /** The [start, end) span a node occupies, or null when it isn't mapped. */
  spanOf(node: OffsetNode): { start: number; end: number } | null;
  /** Every recognized embed, in document order. */
  readonly embeds: readonly OffsetEmbed[];
}

/**
 * Walk `root`'s subtree once and build the offset map. O(nodes); callers
 * rebuild it per query rather than caching, because an `execCommand` can
 * restructure the tree underneath at any time — the design's safety property
 * is that offsets are only ever used across a gap in which no edit happens.
 */
export function buildOffsetMap(root: OffsetNode, opts: OffsetMapOpts = {}): OffsetMap {
  const isEmbed = opts.isEmbed ?? (() => false);
  const isBlock = opts.isBlock ?? ((tag: string) => BLOCK_TAGS.has(tag));

  let text = "";
  const leaves: Leaf[] = [];
  const spans = new Map<OffsetNode, { start: number; end: number }>();
  const embeds: OffsetEmbed[] = [];

  const push = (
    kind: Leaf["kind"],
    node: OffsetNode,
    parent: OffsetNode,
    index: number,
    s: string,
  ) => {
    const start = text.length;
    text += s;
    leaves.push({ kind, node, parent, index, start, end: text.length });
  };

  const visit = (node: OffsetNode, parent: OffsetNode, index: number): void => {
    const start = text.length;
    if (node.nodeType === 3) {
      push("text", node, parent, index, node.data ?? "");
      spans.set(node, { start, end: text.length });
      return;
    }
    if (node.nodeType !== 1) {
      spans.set(node, { start, end: start });
      return;
    }
    if (isEmbed(node)) {
      push("atomic", node, parent, index, EMBED_CHAR);
      embeds.push({ node, start });
      spans.set(node, { start, end: text.length });
      return;
    }
    const tag = (node.tagName ?? "").toUpperCase();
    if (tag === "BR") {
      push("atomic", node, parent, index, "\n");
      spans.set(node, { start, end: text.length });
      return;
    }
    const kids = node.childNodes;
    if (kids) {
      for (let i = 0; i < kids.length; i++)
        visit(checkedInvariant(kids[i], "required kids[i]"), node, i);
    }
    // Exactly one newline per block boundary — but never a second one when the
    // subtree already closed with one (nested blocks: li inside ul).
    if (isBlock(tag) && text.length > 0 && !text.endsWith("\n")) {
      push("atomic", node, parent, index, "\n");
    }
    spans.set(node, { start, end: text.length });
  };

  const rootKids = root.childNodes;
  if (rootKids) {
    for (let i = 0; i < rootKids.length; i++)
      visit(checkedInvariant(rootKids[i], "required rootKids[i]"), root, i);
  }
  spans.set(root, { start: 0, end: text.length });

  const pointForLeaf = (leaf: Leaf, offset: number): OffsetPoint => {
    if (leaf.kind === "text") {
      const local = Math.max(0, Math.min(offset - leaf.start, leaf.end - leaf.start));
      return { node: leaf.node, offset: local };
    }
    return { node: leaf.parent, offset: offset <= leaf.start ? leaf.index : leaf.index + 1 };
  };

  return {
    text,
    length: text.length,
    embeds,

    spanOf(node: OffsetNode) {
      return spans.get(node) ?? null;
    },

    pointAt(offset: number, bias: "start" | "end" = "start"): OffsetPoint {
      const pos = Math.max(0, Math.min(offset, text.length));
      if (leaves.length === 0) return { node: root, offset: 0 };
      if (bias === "start") {
        for (const leaf of leaves) {
          if (leaf.kind === "text" && pos >= leaf.start && pos < leaf.end) {
            return pointForLeaf(leaf, pos);
          }
        }
        for (const leaf of leaves) {
          if (pos >= leaf.start && pos <= leaf.end) return pointForLeaf(leaf, pos);
        }
        return pointForLeaf(
          checkedInvariant(leaves[leaves.length - 1], "required leaves[leaves.length - 1]"),
          pos,
        );
      }
      for (let i = leaves.length - 1; i >= 0; i--) {
        const leaf = checkedInvariant(leaves[i], "required leaves[i]");
        if (leaf.kind === "text" && pos > leaf.start && pos <= leaf.end) {
          return pointForLeaf(leaf, pos);
        }
      }
      for (let i = leaves.length - 1; i >= 0; i--) {
        const leaf = checkedInvariant(leaves[i], "required leaves[i]");
        if (pos >= leaf.start && pos <= leaf.end) return pointForLeaf(leaf, pos);
      }
      return pointForLeaf(checkedInvariant(leaves[0], "required leaves[0]"), pos);
    },

    offsetOf(node: OffsetNode, offset: number): number | null {
      const span = spans.get(node);
      if (!span) return null;
      if (node.nodeType === 3) {
        return span.start + Math.max(0, Math.min(offset, (node.data ?? "").length));
      }
      const kids = node.childNodes;
      if (kids && offset < kids.length) {
        const child = checkedInvariant(
          kids[Math.max(0, offset)],
          "required kids[Math.max(0, offset)]",
        );
        return spans.get(child)?.start ?? span.start;
      }
      return span.end;
    },
  };
}
