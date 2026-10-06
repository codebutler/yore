import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  initialRichFontChoice,
  resolveRichFontChoice,
  richFontChoiceMatches,
  type RichFontChoiceContext,
} from "../../../platform/renderer/rich-text-font-choice.ts";
import {
  richFontChoiceAttributes,
  type RichFontChoice,
} from "../../../platform/renderer/rich-text-style.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "./html.ts";

/** A leaf-local style overrides inherited font choices without rewriting links,
 * block attributes or unselected inline content. Already matching runs stay raw. */
export function formatRichFontChoice(
  state: RichDocumentState,
  choice: RichFontChoice,
  options: RichDocumentOptions,
): RichDocumentState {
  const attributes = richFontChoiceAttributes(choice);
  const { anchor, focus } = state.current.selection;
  const from = Math.min(anchor, focus),
    to = Math.max(anchor, focus);
  if (from === to) return state;
  const map = buildOffsetMap(state.current.root, options.offsets);
  const visit = (node: RichHtmlNode, parent: RichFontChoiceContext): RichHtmlNode[] => {
    if (options.offsets?.isEmbed?.(node)) return [node];
    if (node.nodeType === 3) {
      const span = map.spanOf(node);
      if (!span || span.end <= from || span.start >= to || richFontChoiceMatches(parent, choice))
        return [node];
      const text = node.data ?? "",
        a = Math.max(0, from - span.start),
        b = Math.min(text.length, to - span.start);
      return [
        ...(a ? [{ ...node, data: text.slice(0, a) }] : []),
        {
          nodeType: 1,
          namespace: "http://www.w3.org/1999/xhtml",
          tagName: "SPAN",
          attributes,
          childNodes: [{ ...node, data: text.slice(a, b) }],
        },
        ...(b < text.length ? [{ ...node, data: text.slice(b) }] : []),
      ];
    }
    const context = resolveRichFontChoice(parent, node);
    const children = node.childNodes.flatMap((child) => visit(child, context));
    return children.length === node.childNodes.length &&
      children.every((child, index) => child === node.childNodes[index])
      ? [node]
      : [{ ...node, childNodes: children }];
  };
  const root = visit(state.current.root, initialRichFontChoice)[0];
  if (root === state.current.root) return state;
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "family" in choice ? "Font family" : "Font size",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: root.childNodes,
        },
      ],
      selection: state.current.selection,
    },
    options,
  );
}
