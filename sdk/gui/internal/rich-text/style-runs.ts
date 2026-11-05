import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  transactRichDocument,
  type RichDocumentState,
  type RichDocumentOptions,
} from "./document.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

/** Apply a platform-resolved inline style to mismatching selected text runs. */
export function formatRichTextRuns<Context>(
  state: RichDocumentState,
  options: RichDocumentOptions,
  format: {
    readonly attributes: Readonly<Record<string, string>>;
    readonly label: string;
    readonly initial: Context;
    readonly resolve: (parent: Context, node: RichHtmlNode) => Context;
    readonly matches: (context: Context) => boolean;
  },
): RichDocumentState {
  const { attributes, label, initial, resolve, matches } = format;
  const { anchor, focus } = state.current.selection;
  const from = Math.min(anchor, focus),
    to = Math.max(anchor, focus);
  if (from === to) return state;
  const map = buildOffsetMap(state.current.root, options.offsets);
  const visit = (node: RichHtmlNode, parent: Context): RichHtmlNode[] => {
    if (options.offsets?.isEmbed?.(node)) return [node];
    if (node.nodeType === 3) {
      const span = map.spanOf(node);
      if (!span || span.end <= from || span.start >= to || matches(parent)) return [node];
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
    const context = resolve(parent, node);
    const children = node.childNodes.flatMap((child) => visit(child, context));
    return children.length === node.childNodes.length &&
      children.every((child, index) => child === node.childNodes[index])
      ? [node]
      : [{ ...node, childNodes: children }];
  };
  const root = visit(state.current.root, initial)[0] ?? state.current.root;
  if (root === state.current.root) return state;
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label,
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
