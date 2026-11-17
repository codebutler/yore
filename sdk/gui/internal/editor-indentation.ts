import {
  EditorState,
  IndentContext,
  getIndentation,
  indentString,
  ensureSyntaxTree,
  Language,
  indentNodeProp,
  jsonLanguage,
  htmlLanguage,
  markdownLanguage,
  parseMixed,
} from "../../../vendor/editor-indent/editor-indent.mjs";
import type { MarkdownParser } from "@lezer/markdown";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

import type { EditorIndentation } from "./editor-indentation-contract.ts";

// The former Wren stream language has no indentation rule. Processing
// instruction bodies retain that policy inside HTML and Markdown as well.
const processingInstructions = new Set([
  "ProcessingInst",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
]);
const html = htmlLanguage.configure({
  props: [
    indentNodeProp.add((type) => (processingInstructions.has(type.name) ? () => null : undefined)),
  ],
});
const markdown = new Language(
  markdownLanguage.data,
  (markdownLanguage.parser as MarkdownParser).configure({
    wrap: parseMixed((node) =>
      ["HTMLBlock", "HTMLTag", "CommentBlock"].includes(node.name) ? { parser: html.parser } : null,
    ),
  }),
  [],
  "markdown",
);

/** Worker-only read-only analysis. No view, history, mutable document owner or
 * host service is created here. Returned changes address the exact source bytes.
 * Parsing advances in the language service's normal bounded work slices. */
export async function indentEditorSelection(
  document: string,
  language: CodeEditorLanguage,
  selections: readonly EditingSelection[],
): Promise<EditorIndentation> {
  if (language === null || language === "wren") return { edits: [], selections };
  let state = EditorState.create({
    doc: document,
    extensions: [
      EditorState.lineSeparator.of("\n"),
      language === "json" ? jsonLanguage : language === "html" ? html : markdown,
    ],
  });
  while (!ensureSyntaxTree(state, state.doc.length))
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  // Publish the completed parse into this analysis snapshot; document bytes
  // are unchanged. getIndentation reads the state's tree, not its parse context.
  state = state.update({}).state;
  const starts = new Map<number, number>();
  for (const range of selections) {
    const from = Math.min(range.anchor, range.focus),
      to = Math.max(range.anchor, range.focus);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > document.length)
      throw new RangeError("Invalid indentation selection");
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      if (from === to || to > line.from)
        starts.set(line.from, Math.min(starts.get(line.from) ?? from, from));
      pos = line.to + 1;
    }
  }
  const updated = new Map<number, number>();
  const context = new IndentContext(state, {
    overrideIndentation: (start) => updated.get(start) ?? -1,
  });
  const edits: { from: number; to: number; text: string }[] = [];
  for (const [from, selectedFrom] of [...starts].sort(([a], [b]) => a - b)) {
    const line = state.doc.lineAt(from);
    let indentation = getIndentation(context, from);
    if (indentation === null) continue;
    if (!line.text.trim()) indentation = 0;
    // CRLF and bare CR remain bytes, never part of the replaceable prefix.
    const match = /^[^\S\r\n]*/.exec(line.text);
    if (!match) throw new Error("Editor whitespace prefix did not match");
    const prefix = match[0];
    const text = indentString(state, indentation);
    if (prefix !== text || selectedFrom < from + prefix.length) {
      updated.set(from, indentation);
      if (prefix.length || text.length) edits.push({ from, to: from + prefix.length, text });
    }
  }
  const changes = state.changes(edits.map((edit) => ({ ...edit, insert: edit.text })));
  return {
    edits,
    selections: selections.map((range) => ({
      anchor: changes.mapPos(range.anchor, 1),
      focus: changes.mapPos(range.focus, 1),
    })),
  };
}
