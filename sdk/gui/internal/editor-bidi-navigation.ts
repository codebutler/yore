import type { EditorBidiRequest, EditorBidiResult } from "./editor-bidi-contract.ts";
import { validEditingBidi, type EditingSelection } from "./editing-session-contract.ts";
import { itemAt } from "../../std/array.ts";

type Plan =
  | { collapsed: EditingSelection }
  | { selection: EditingSelection; move: number; edge: number | null };

/** A snapshot calculation only: the session must admit the result against its
 * revision before selecting. Logical lines retain their original separators. */
export function prepareBidiNavigation(
  document: string,
  selections: readonly EditingSelection[],
  right: boolean,
  extend: boolean,
): { request: EditorBidiRequest; resolve(result: EditorBidiResult): EditingSelection[] } {
  const lines: { text: string }[] = [];
  const starts: number[] = [];
  const byStart = new Map<number, number>();
  const carets: EditorBidiRequest["carets"][number][] = [];
  const lineAt = (offset: number) => {
    const start = offset === 0 ? 0 : document.lastIndexOf("\n", offset - 1) + 1;
    let line = byStart.get(start);
    let end = document.indexOf("\n", start);
    if (end < 0) end = document.length;
    const contentEnd =
      end < document.length && end > start && document[end - 1] === "\r" ? end - 1 : end;
    if (line === undefined) {
      line = lines.length;
      byStart.set(start, line);
      starts.push(start);
      lines.push({ text: document.slice(start, contentEnd) });
    }
    return { line, start, end, contentEnd };
  };
  const plans: Plan[] = selections.map((selection) => {
    if (
      ![selection.anchor, selection.focus].every(
        (offset) => Number.isInteger(offset) && offset >= 0 && offset <= document.length,
      ) ||
      !validEditingBidi(selection.bidi)
    )
      throw new Error("Invalid bidi document selection");
    if (!extend && selection.anchor !== selection.focus) {
      const focus = right
        ? Math.max(selection.anchor, selection.focus)
        : Math.min(selection.anchor, selection.focus);
      return { collapsed: { anchor: focus, focus } };
    }
    const current = lineAt(selection.focus);
    const offset = Math.min(selection.focus, current.contentEnd) - current.start;
    const move = carets.length;
    carets.push({ line: current.line, selection: { ...selection, anchor: offset, focus: offset } });
    const neighbor = right
      ? current.end < document.length
        ? lineAt(current.end + 1)
        : null
      : current.start > 0
        ? lineAt(current.start - 1)
        : null;
    const edge = neighbor ? carets.length : null;
    if (neighbor)
      carets.push({
        line: neighbor.line,
        selection: { anchor: 0, focus: 0 },
        edge: right ? "left" : "right",
      });
    return { selection: { ...selection }, move, edge };
  });
  return {
    request: { lines, carets, right },
    resolve(result) {
      if (result.length !== carets.length) throw new Error("Bidi navigation result count changed");
      return plans.map((plan) => {
        if ("collapsed" in plan) return plan.collapsed;
        let index = plan.move;
        if (result[index] === null && plan.edge !== null) index = plan.edge;
        const moved = itemAt(result, index);
        if (moved === undefined) throw new Error("Missing bidi navigation result");
        if (moved === null) return { ...plan.selection };
        const caret = carets[index];
        const start = caret ? starts[caret.line] : undefined;
        if (start === undefined) throw new Error("Missing bidi navigation line start");
        const focus = start + moved.focus;
        return { ...moved, anchor: extend ? plan.selection.anchor : focus, focus };
      });
    },
  };
}
