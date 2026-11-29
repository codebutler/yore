import type { CodeEditorCompletionScope } from "../../platform/renderer/code-editor-contract.ts";
import type { CompletionOption, EditorCompletion } from "./editor-completion.ts";
import { itemAt } from "../../std/array.ts";

interface RetainedEdit {
  from: number;
  to: number;
  text: string;
  expected: string;
}

/** A scope's edits address the document when the scope was received, not the
 * document after subsequent typing. Reject changed targets as one whole option. */
export class EditorCompletionEdits {
  #source: CodeEditorCompletionScope | null | undefined;
  #edits = new Map<CompletionOption, readonly RetainedEdit[] | null>();

  update(document: string, scope: CodeEditorCompletionScope | null | undefined): void {
    if (this.#source === scope) return;
    this.#source = scope;
    this.#edits.clear();
    const staleSource = scope?.sourceDocument !== undefined && scope.sourceDocument !== document;
    let lines: readonly string[] | undefined;
    const starts: number[] = [];
    const offset = (line: number, col: number): number | null => {
      if (!lines) {
        lines = document.split("\n");
        let start = 0;
        for (const value of lines) {
          starts.push(start);
          start += value.length + 1;
        }
      }
      const value = itemAt(lines, line - 1);
      if (value === undefined) return null;
      const length = value.length - (line < lines.length && value.endsWith("\r") ? 1 : 0);
      const start = starts[line - 1];
      return col - 1 <= length && start !== undefined ? start + col - 1 : null;
    };
    for (const option of scope?.symbols ?? []) {
      if (staleSource && option.additionalEdits?.length) {
        this.#edits.set(option, null);
        continue;
      }
      const edits: RetainedEdit[] = [];
      let valid = true;
      for (const edit of option.additionalEdits ?? []) {
        if (
          ![edit.line, edit.col, edit.endLine, edit.endCol].every(
            (n) => Number.isSafeInteger(n) && n >= 1,
          )
        ) {
          valid = false;
          break;
        }
        const from = offset(edit.line, edit.col),
          to = offset(edit.endLine, edit.endCol);
        if (from === null || to === null || to < from) {
          valid = false;
          break;
        }
        edits.push({ from, to, text: edit.text, expected: document.slice(from, to) });
      }
      this.#edits.set(option, valid ? edits : null);
    }
  }

  map(map: (offset: number, association?: -1 | 1) => number): void {
    for (const [option, edits] of this.#edits) {
      if (!edits?.length) continue;
      this.#edits.set(
        option,
        edits.map((edit) => {
          // Insertions stay before typing at the same boundary (notably import
          // insertion at document start while the first identifier is typed).
          const from = map(edit.from, edit.from === edit.to ? -1 : 1);
          return { ...edit, from, to: edit.from === edit.to ? from : map(edit.to, -1) };
        }),
      );
    }
  }

  resolve(
    option: CompletionOption,
    document: string,
    from: number,
    to: number,
  ): readonly RetainedEdit[] | null {
    const edits = this.#edits.get(option);
    if (edits === null) return null;
    if (!edits) return "additionalEdits" in option && option.additionalEdits?.length ? null : [];
    let end = -1;
    for (const edit of [...edits].sort((a, b) => a.from - b.from || a.to - b.to)) {
      if (
        edit.from < end ||
        edit.to < edit.from ||
        document.slice(edit.from, edit.to) !== edit.expected ||
        (edit.from < to && edit.to > from) ||
        (edit.from === edit.to && edit.from > from && edit.from < to)
      )
        return null;
      end = edit.to;
    }
    return edits;
  }

  filter(completion: EditorCompletion | null, document: string): EditorCompletion | null {
    if (!completion) return null;
    const selected = completion.options[completion.selected];
    const options = completion.options.filter(
      (option) => this.resolve(option, document, completion.from, completion.to) !== null,
    );
    return options.length
      ? { ...completion, options, selected: selected ? Math.max(0, options.indexOf(selected)) : 0 }
      : null;
  }
}
