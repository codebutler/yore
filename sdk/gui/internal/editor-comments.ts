import { requiredValue } from "./invariant.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

export type EditorCommentKind = "html" | "slash" | "block";
export interface EditorCommentRegion {
  readonly start: number;
  readonly end: number;
  readonly kind: EditorCommentKind;
}
type Edit = { from: number; to: number; text: string };

/** Comment commands produce one ordinary buffer transaction. No text is
 * normalized, so line terminators and selection direction survive undo. */
export function editorCommentEdits(
  text: string,
  selections: readonly EditingSelection[],
  byLine: boolean,
  kindAt: (offset: number) => EditorCommentKind | null,
): Edit[] | null {
  const lineStart = (at: number) => (at ? text.lastIndexOf("\n", at - 1) + 1 : 0);
  const lineEnd = (at: number) => {
    const end = text.indexOf("\n", at);
    return end < 0 ? text.length : end > 0 && text[end - 1] === "\r" ? end - 1 : end;
  };
  const ranges = selections.map((selection) => {
    let from = Math.min(selection.anchor, selection.focus);
    let to = Math.max(selection.anchor, selection.focus);
    if (byLine) {
      if (to > from && text[to - 1] === "\n") to--;
      from = lineStart(from);
      to = lineEnd(to);
    }
    return { from, to, kind: kindAt(from) };
  });
  if (ranges.some((range) => !range.kind)) return null;

  const edits: Edit[] = [];
  if (byLine && ranges.every((range) => range.kind === "slash")) {
    const lines = new Map<number, { at: number; end: number; indent: number; comment: number }>();
    for (const range of ranges) {
      const group: { at: number; end: number; indent: number; comment: number }[] = [];
      for (let at = range.from; at <= range.to; ) {
        const end = lineEnd(at);
        const value = text.slice(at, end);
        const indent = requiredValue(
          /^[\t ]*/.exec(value),
          "editor-comments.ts: expected /^[\\t ]*/.exec(value)",
        )[0].length;
        if (
          value.length > indent ||
          range.from === range.to ||
          (end === range.to && at === range.from)
        )
          group.push({ at, end, indent, comment: value.startsWith("//", indent) ? indent : -1 });
        const newline = text.indexOf("\n", end);
        if (newline < 0) break;
        at = newline + 1;
      }
      const indent = group.reduce((minimum, line) => Math.min(minimum, line.indent), Infinity);
      for (const line of group) if (!lines.has(line.at)) lines.set(line.at, { ...line, indent });
    }
    const uncomment = [...lines.values()].every((line) => line.comment >= 0);
    for (const line of lines.values()) {
      const from = line.at + (uncomment ? line.comment : line.indent);
      edits.push(
        uncomment
          ? { from, to: from + 2 + Number(text[from + 2] === " "), text: "" }
          : { from, to: from, text: "// " },
      );
    }
  } else {
    const groups: { from: number; to: number; kind: EditorCommentKind }[] = [];
    for (const range of ranges) {
      const from = byLine
        ? range.from +
          requiredValue(
            /^[\t ]*/.exec(text.slice(range.from, range.to)),
            "editor-comments.ts: expected /^[\\t ]*/.exec(text.slice(range.from, range.to))",
          )[0].length
        : range.from;
      const previous = groups.at(-1);
      if (previous && previous.to >= from && previous.kind === range.kind)
        previous.to = Math.max(previous.to, range.to);
      else
        groups.push({
          from,
          to: range.to,
          kind: requiredValue(range.kind, "editor-comments.ts: expected range.kind"),
        });
    }
    const plans = groups.map(({ from, to, kind }) => {
      const open = kind === "html" ? "<!--" : "/*";
      const close = kind === "html" ? "-->" : "*/";
      const selected = text.slice(from, to);
      const left =
        from +
        requiredValue(
          /^\s*/.exec(selected),
          "editor-comments.ts: expected /^\\s*/.exec(selected)",
        )[0].length;
      const right =
        to -
        requiredValue(
          /\s*$/.exec(selected),
          "editor-comments.ts: expected /\\s*$/.exec(selected)",
        )[0].length;
      let start = -1,
        end = -1;
      if (
        right - left >= open.length + close.length &&
        text.startsWith(open, left) &&
        text.slice(right - close.length, right) === close
      ) {
        start = left;
        end = right - close.length;
      } else {
        const before = text.slice(Math.max(0, from - 50), from).trimEnd();
        const after = text.slice(to, to + 50).trimStart();
        if (before.endsWith(open) && after.startsWith(close)) {
          start = Math.max(0, from - 50) + before.length - open.length;
          end = to + text.slice(to, to + 50).length - after.length;
        }
      }
      return { from, to, open, close, start, end };
    });
    const uncomment = plans.every((plan) => plan.start >= 0);
    for (const plan of plans) {
      if (uncomment) {
        const afterOpen = plan.start + plan.open.length;
        const openEnd = afterOpen + Number(text[afterOpen] === " ");
        edits.push({ from: plan.start, to: openEnd, text: "" });
        edits.push({
          from: Math.max(openEnd, plan.end - Number(text[plan.end - 1] === " ")),
          to: plan.end + plan.close.length,
          text: "",
        });
      } else if (plan.start < 0) {
        edits.push({ from: plan.from, to: plan.from, text: plan.open + " " });
        edits.push({ from: plan.to, to: plan.to, text: " " + plan.close });
      }
    }
  }
  // Multiple selections can identify the same surrounding comment.
  const unique = [...new Map(edits.map((edit) => [JSON.stringify(edit), edit])).values()];
  unique.sort((a, b) => a.from - b.from || a.to - b.to);
  if (
    unique.some((edit, index) => {
      const previous = unique[index - 1];
      return previous !== undefined && edit.from < previous.to;
    })
  )
    return null;
  return unique;
}
