import { editorLiteralAt, wrenLiteralAt, type EditorSyntaxSnapshot } from "./editor-syntax.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";

/** Reuse verified Wren lexical boundaries; re-scan only the changed suffix up
 * to the queried caret. A bounded scan returns unknown rather than guessing. */
export class EditorLexicalPrefix {
  #text: string | null = null;
  #literals: EditorSyntaxSnapshot["literals"] = [];
  #dirty = 0;

  accept(text: string, language: CodeEditorLanguage, snapshot: EditorSyntaxSnapshot): void {
    this.#text = language === "wren" ? text : null;
    this.#literals = snapshot.literals;
    this.#dirty = text.length;
  }

  map(before: string, after: string): void {
    if (this.#text !== before) {
      this.#text = null;
      return;
    }
    let prefix = 0;
    const limit = Math.min(this.#dirty, before.length, after.length);
    while (prefix < limit && before[prefix] === after[prefix]) prefix++;
    // Include the preceding character: typing '*' after '/' may open a comment.
    let start = Math.max(0, prefix - 1);
    for (const literal of this.#literals) {
      if (literal.start > start) break;
      if (literal.end >= start) {
        start = literal.start;
        break;
      }
    }
    this.#dirty = Math.min(this.#dirty, start);
    this.#text = after;
  }

  literalAt(text: string, offset: number): boolean | null {
    if (this.#text !== text) return null;
    if (offset <= this.#dirty) return editorLiteralAt(text, this.#literals, offset);
    if (offset - this.#dirty > 16 * 1024) return null;
    // Two characters of lookahead distinguish comment boundaries at the caret.
    let end = Math.min(text.length, offset + 2);
    // Do not cut a lexer escape in half at the artificial fragment boundary.
    if (end < text.length && text[end - 1] === "\\") end++;
    const fragment = text.slice(this.#dirty, end);
    return wrenLiteralAt(fragment, offset - this.#dirty);
  }
}
