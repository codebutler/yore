import { RichEditingSession } from "../../sdk/gui/internal/rich-text/session.ts";
import {
  createRichDocument,
  replaceRichDocument,
} from "../../sdk/gui/internal/rich-text/document.ts";
// Browser-only semantic comparison, invoked through pinned agent-browser.
// Detached Range operations are not physical input or rendering acceptance.
export async function probeRichTextRanges() {
  const { parseRichHtml, serializeRichHtml } =
    await import("../../sdk/platform/renderer/rich-text-html.ts");
  const { replaceRichRange, richTextLeaf, richPasteNodes } =
    await import("../../sdk/gui/internal/rich-text/range.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const policy = { dropTags: [], dropAttrPrefixes: [], urlAttrs: [], allowUrl: () => true };
  const fixtures = [
    "",
    "abc",
    "<p>אé👩🏽‍💻</p>",
    "<table><tr><td>ab</td><td>cd</td></tr></table>",
    "<p>abc</p>",
    "<p><b>ab</b><i>cd</i></p>",
    "<p>ab</p><p>cd</p>",
    "<ul><li>ab</li><li>cd</li></ul>",
    '<p>a<br>b<img class="clipart" src="art">c</p>',
    "<p></p><p>a</p>",
    "<p>a<!--x-->b</p>",
    "<p>a<span></span>b</p>",
    "<blockquote><p>ab</p><p>cd</p></blockquote>",
    '<p>a<svg class="fancytext"><text>art</text></svg>b</p>',
  ];
  const isEmbed = (node) =>
    node.nodeType === 1 &&
    (node.getAttribute?.("class") ?? node.attributes?.class ?? "")
      .split(/\s+/)
      .some((c) => c === "clipart" || c === "fancytext");
  const structure = (node) => {
    if (node.nodeType === 3 || node.nodeType === 8) return [node.nodeType, node.data];
    return [
      node.nodeType,
      node.namespaceURI ?? node.namespace,
      node.tagName,
      Object.entries(
        node.getAttributeNames
          ? Object.fromEntries(
              node.getAttributeNames().map((name) => [name, node.getAttribute(name)]),
            )
          : node.attributes,
      ).sort(),
      Array.from(node.childNodes).map(structure),
    ];
  };
  let checks = 0;
  const failures = [];
  for (const source of fixtures) {
    const parsed = parseRichHtml(source, policy);
    const map = buildOffsetMap(parsed.root, { isEmbed });
    for (let from = 0; from <= map.length; from++)
      for (let to = from; to <= map.length; to++)
        for (const kind of ["text", "delete", "paste", "html"]) {
          const editor = document.createElement("div");
          const doc = new DOMParser().parseFromString(source, "text/html");
          editor.append(...doc.body.childNodes);
          const before = buildOffsetMap(editor, { isEmbed });
          const a = before.pointAt(from, "start"),
            b = before.pointAt(to, "end");
          const range = document.createRange();
          range.setStart(a.node, a.offset);
          range.setEnd(b.node, b.offset);
          range.deleteContents();
          let nodes = [];
          if (kind === "text") {
            range.insertNode(document.createTextNode("X"));
            nodes = [richTextLeaf("X")];
          }
          if (kind === "paste") {
            const frag = document.createDocumentFragment();
            frag.append(
              document.createTextNode("X"),
              document.createElement("br"),
              document.createTextNode("Y"),
            );
            range.insertNode(frag);
            nodes = richPasteNodes("X\r\nY");
          }
          if (kind === "html") {
            const fragment = document.createDocumentFragment();
            const source = new DOMParser().parseFromString("<b>X</b><i>Y</i>", "text/html");
            fragment.append(...source.body.childNodes);
            range.insertNode(fragment);
            nodes = parseRichHtml("<b>X</b><i>Y</i>", policy).root.childNodes;
          }
          range.collapse(false);
          const caret = buildOffsetMap(editor, { isEmbed }).offsetOf(
            range.endContainer,
            range.endOffset,
          );
          const result = replaceRichRange(parsed.root, { from, to }, nodes, { isEmbed });
          const shared = serializeRichHtml(result.root, policy).html;
          const browser = parseRichHtml(editor.innerHTML, policy, "fragment").html;
          const sameStructure =
            JSON.stringify(result.root.childNodes.map(structure)) ===
            JSON.stringify(Array.from(editor.childNodes).map(structure));
          const state = createRichDocument(source, { policy, offsets: { isEmbed } });
          const transaction = replaceRichDocument(
            state,
            {
              baseRevision: 0,
              label: "Browser comparison",
              range: { from, to },
              content:
                kind === "html"
                  ? { type: "html", html: "<b>X</b><i>Y</i>" }
                  : {
                      type: kind === "paste" ? "paste-text" : "text",
                      text: kind === "delete" ? "" : kind === "paste" ? "X\r\nY" : "X",
                    },
            },
            { policy, offsets: { isEmbed } },
          );
          const sameTransaction =
            transaction.current.html === editor.innerHTML &&
            transaction.current.selection.anchor === caret &&
            transaction.current.selection.focus === caret &&
            buildOffsetMap(transaction.current.root, { isEmbed }).text ===
              buildOffsetMap(editor, { isEmbed }).text;
          const owner = new RichEditingSession(source, { policy, offsets: { isEmbed } });
          const ownerBefore = owner.snapshot();
          const owned = owner.apply({
            session: ownerBefore.session,
            baseRevision: ownerBefore.state.revision,
            command: {
              type: "replace",
              label: "Browser comparison",
              range: { from, to },
              content:
                kind === "html"
                  ? { type: "html", html: "<b>X</b><i>Y</i>" }
                  : {
                      type: kind === "paste" ? "paste-text" : "text",
                      text: kind === "delete" ? "" : kind === "paste" ? "X\r\nY" : "X",
                    },
            },
          });
          const sameOwner =
            owned.document.current.html === editor.innerHTML &&
            owned.state.text === buildOffsetMap(editor, { isEmbed }).text &&
            owned.state.selection.anchor === caret &&
            owned.state.selection.focus === caret;
          owner.dispose();
          checks++;
          if (
            shared !== browser ||
            result.caret !== caret ||
            !sameStructure ||
            !sameTransaction ||
            !sameOwner
          )
            failures.push({
              source,
              from,
              to,
              kind,
              shared,
              browser,
              caret,
              sharedCaret: result.caret,
              sameStructure,
              sameTransaction,
              sameOwner,
              transactionHtml: transaction.current.html,
            });
        }
  }
  return { checks, failures: failures.slice(0, 25), failureCount: failures.length };
}
