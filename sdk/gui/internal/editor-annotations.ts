import type { CodeEditorState } from "../../platform/renderer/code-editor-contract.ts";
import type { TextRangeState } from "../../platform/renderer/types.ts";
import { signatureText } from "../../platform/renderer/code-editor-signature.ts";
import {
  editorDecorations,
  mergeEditorRanges,
  type EditorInlineHint,
} from "./editor-decorations.ts";

const fields = ["semanticTokens", "highlights", "diagnostics"] as const;
export interface EditorDiagnostic {
  readonly from: number;
  readonly to: number;
  readonly message: string;
  readonly severity: "error" | "warning" | "info";
}
type Field = (typeof fields)[number];
function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}
export interface PreeditProjection {
  start: number;
  end: number;
  length: number;
}
export function projectEditingOffset(offset: number, preedit: PreeditProjection | null): number {
  if (!preedit || offset <= preedit.start) return offset;
  return offset >= preedit.end
    ? offset + preedit.length - (preedit.end - preedit.start)
    : preedit.start;
}

/** Retained language-service results follow transactions until the app supplies
 * a new result. A document projection with the same arrays is not a new result. */
export class EditorAnnotations {
  #diagnostics: EditorDiagnostic[] = [];
  get diagnostics(): readonly EditorDiagnostic[] {
    return this.#diagnostics;
  }
  diagnosticAt(offset: number): { offset: number; text: string } | null {
    const found = this.#diagnostics.filter((item) =>
      item.from === item.to ? offset === item.from : offset >= item.from && offset < item.to,
    );
    return found.length
      ? {
          offset: Math.min(...found.map((item) => item.from)),
          text: found.map((item) => `${item.severity}: ${item.message}`).join("\n"),
        }
      : null;
  }
  #source: CodeEditorState | undefined;
  #groups = new Map<Field, readonly TextRangeState[]>();
  #hints: readonly EditorInlineHint[] = [];
  #signature: { offset: number; text: string; ranges: readonly TextRangeState[] } | null = null;
  revision = 0;

  update(document: string, code: CodeEditorState | undefined): void {
    if (this.#source?.diagnostics !== code?.diagnostics) {
      const lines = document.split("\n");
      const starts: number[] = [];
      let at = 0;
      for (const line of lines) {
        starts.push(at);
        at += line.length + 1;
      }
      this.#diagnostics = (code?.diagnostics ?? []).map((item) => {
        const row = Math.max(0, Math.min(lines.length - 1, Math.floor(item.line) - 1));
        const line = requiredAt(lines, row, "Diagnostic line");
        const start = requiredAt(starts, row, "Diagnostic line start");
        const length = line.length - (row < lines.length - 1 && line.endsWith("\r") ? 1 : 0);
        const from = start + Math.max(0, Math.min(length, (item.col ?? 1) - 1));
        const to = Math.max(
          from,
          start + Math.max(0, Math.min(length, (item.endCol ?? length + 1) - 1)),
        );
        return { from, to, message: item.message, severity: item.severity };
      });
    }
    for (const field of fields) {
      if (this.#source?.[field] === code?.[field]) continue;
      this.#groups.set(
        field,
        code
          ? editorDecorations(document, [], {
              ...code,
              semanticTokens: [],
              highlights: [],
              diagnostics: [],
              inlayHints: [],
              [field]: code[field],
            }).ranges
          : [],
      );
      this.revision++;
    }
    if (this.#source?.inlayHints !== code?.inlayHints) {
      this.#hints = editorDecorations(document, [], code).hints;
      this.revision++;
    }
    if (this.#source?.signatureHelp !== code?.signatureHelp) {
      const help = code?.signatureHelp;
      if (help?.signatures.length) {
        const lines = document.split("\n");
        const row = Math.max(0, Math.min(lines.length - 1, Math.floor(help.line) - 1));
        const start = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0);
        this.#signature = {
          offset:
            start +
            Math.max(0, Math.min(requiredAt(lines, row, "Signature line").length, help.col - 1)),
          ...signatureText(help),
        };
      } else this.#signature = null;
      this.revision++;
    }
    this.#source = code;
  }

  map(map: (offset: number) => number): void {
    this.#diagnostics = this.#diagnostics.flatMap((item) => {
      const from = map(item.from),
        to = map(item.to);
      return item.to > item.from && to <= from ? [] : [{ ...item, from, to }];
    });
    for (const [field, ranges] of this.#groups)
      this.#groups.set(
        field,
        ranges
          .map((range) => ({ ...range, start: map(range.start), end: map(range.end) }))
          .filter((range) => range.end > range.start),
      );
    this.#hints = this.#hints.map((hint) => ({ ...hint, offset: map(hint.offset) }));
    if (this.#signature)
      this.#signature = { ...this.#signature, offset: map(this.#signature.offset) };
    this.revision++;
  }

  present(syntax: readonly TextRangeState[], preedit: PreeditProjection | null) {
    const project = (offset: number) => projectEditingOffset(offset, preedit);
    const ranges: TextRangeState[] = [...syntax];
    for (const field of fields)
      for (const range of this.#groups.get(field) ?? []) {
        // Provisional IME text has its own syntax. Never give it semantic marks
        // that belonged to the selected committed text it temporarily replaces.
        if (!preedit || range.end <= preedit.start || range.start >= preedit.end)
          ranges.push({
            ...range,
            start:
              preedit && range.start === preedit.start && preedit.start === preedit.end
                ? range.start + preedit.length
                : project(range.start),
            end: project(range.end),
          });
        else {
          if (range.start < preedit.start) ranges.push({ ...range, end: preedit.start });
          if (range.end > preedit.end)
            ranges.push({
              ...range,
              start: preedit.start + preedit.length,
              end: project(range.end),
            });
        }
      }
    return {
      ranges: mergeEditorRanges(ranges),
      hints: this.#hints
        .filter((hint) => !preedit || hint.offset <= preedit.start || hint.offset >= preedit.end)
        .map((hint) => ({ ...hint, offset: project(hint.offset) })),
      signature: this.#signature
        ? { ...this.#signature, offset: project(this.#signature.offset) }
        : null,
    };
  }
}
