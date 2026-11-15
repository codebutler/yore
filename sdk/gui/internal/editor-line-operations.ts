import type { EditingSelection } from "./editing-session-contract.ts";
import { itemAt } from "../../std/array.ts";

interface Line {
  start: number;
  end: number;
  next: number;
}

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Line transforms preserve authored terminators, including mixed LF/CRLF.
 * Adjacent selected lines form one block, even when selected by several carets. */
export function editorLineOperation(
  text: string,
  selections: readonly EditingSelection[],
  operation: "move-up" | "move-down" | "copy-up" | "copy-down" | "delete",
  nextRow?: readonly (number | null | undefined)[],
) {
  const lines: Line[] = [];
  for (let start = 0; ; ) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) {
      lines.push({ start, end: text.length, next: text.length });
      break;
    }
    lines.push({
      start,
      end: newline > start && text[newline - 1] === "\r" ? newline - 1 : newline,
      next: newline + 1,
    });
    start = newline + 1;
  }
  const lineAt = (offset: number) => {
    let low = 0,
      high = lines.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (requiredAt(lines, mid, "Line").start <= offset) low = mid;
      else high = mid;
    }
    return low;
  };
  const blocks: { first: number; last: number; indices: number[] }[] = [];
  const ordered = selections
    .map((range, index) => ({ range, index }))
    .sort(
      (a, b) => Math.min(a.range.anchor, a.range.focus) - Math.min(b.range.anchor, b.range.focus),
    );
  for (const { range, index } of ordered) {
    const from = Math.min(range.anchor, range.focus),
      to = Math.max(range.anchor, range.focus);
    const first = lineAt(from);
    let last = lineAt(to);
    if (to > from && requiredAt(lines, last, "Line").start === to) last--;
    const previous = blocks.at(-1);
    if (previous && previous.last + 1 >= first) {
      previous.last = Math.max(previous.last, last);
      previous.indices.push(index);
    } else blocks.push({ first, last, indices: [index] });
  }
  if (operation === "delete") {
    const edits = blocks.map(({ first, last }) => ({
      from: first > 0 ? requiredAt(lines, first - 1, "Line").end : 0,
      to: first > 0 ? requiredAt(lines, last, "Line").end : requiredAt(lines, last, "Line").next,
      text: "",
    }));
    const removed = [0];
    for (const edit of edits)
      removed.push(requiredAt(removed, removed.length - 1, "Removed length") + edit.to - edit.from);
    const map = (offset: number) => {
      let low = 0,
        high = edits.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (requiredAt(edits, mid, "Edit").to < offset) low = mid + 1;
        else high = mid;
      }
      return (
        Math.min(offset, edits[low]?.from ?? offset) - requiredAt(removed, low, "Removed length")
      );
    };
    const ranges = selections.map((range, index) => {
      const row = lineAt(range.focus);
      const next = itemAt(lines, row + 1);
      const supplied = nextRow?.[index];
      const target =
        supplied === null
          ? range.focus
          : (supplied ??
            (next
              ? Math.min(next.end, next.start + range.focus - requiredAt(lines, row, "Line").start)
              : range.focus));
      const at = map(target);
      return { anchor: at, focus: at };
    });
    return { edits, ranges };
  }
  const edits: { from: number; to: number; text: string }[] = [];
  const ranges = selections.map((range) => ({ ...range }));
  const down = operation.endsWith("down");
  const copy = operation.startsWith("copy");
  let accumulated = 0;
  for (const block of blocks) {
    const first = requiredAt(lines, block.first, "First line");
    const last = requiredAt(lines, block.last, "Last line");
    let shift = accumulated;
    if (copy) {
      const separator =
        last.next > last.end
          ? text.slice(last.end, last.next)
          : block.first > 0
            ? text.slice(requiredAt(lines, block.first - 1, "Previous line").end, first.start)
            : "\n";
      const content = text.slice(first.start, last.end);
      const at = down ? first.start : last.end;
      const insert = down ? content + separator : separator + content;
      edits.push({ from: at, to: at, text: insert });
      if (down) shift += insert.length;
      accumulated += insert.length;
    } else if (down && block.last + 1 < lines.length) {
      const next = requiredAt(lines, block.last + 1, "Next line");
      const separator = text.slice(last.end, next.start);
      const insert = text.slice(next.start, next.end) + separator;
      edits.push(
        { from: first.start, to: first.start, text: insert },
        { from: last.end, to: next.end, text: "" },
      );
      shift += insert.length;
    } else if (!down && block.first > 0) {
      const previous = requiredAt(lines, block.first - 1, "Previous line");
      const insert =
        text.slice(previous.end, first.start) + text.slice(previous.start, previous.end);
      edits.push(
        { from: previous.start, to: first.start, text: "" },
        { from: last.end, to: last.end, text: insert },
      );
      shift -= first.start - previous.start;
    }
    for (const index of block.indices) {
      const range = requiredAt(selections, index, "Selection");
      ranges[index] = { anchor: range.anchor + shift, focus: range.focus + shift };
    }
  }
  if (copy) {
    // Match selection mapping at insertion boundaries: copy-down moves an
    // endpoint at the insertion into the lower copy; copy-up keeps it above.
    // An endpoint after an insertion always follows its original document byte.
    const cumulative = [0];
    for (const edit of edits)
      cumulative.push(
        requiredAt(cumulative, cumulative.length - 1, "Cumulative offset") + edit.text.length,
      );
    const mapped = (offset: number) => {
      let low = 0,
        high = edits.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const edit = requiredAt(edits, mid, "Edit");
        if (edit.from < offset || (down && edit.from === offset)) low = mid + 1;
        else high = mid;
      }
      return offset + requiredAt(cumulative, low, "Cumulative offset");
    };
    for (let index = 0; index < selections.length; index++) {
      ranges[index] = {
        anchor: mapped(requiredAt(selections, index, "Selection").anchor),
        focus: mapped(requiredAt(selections, index, "Selection").focus),
      };
    }
  }
  const length = text.length + accumulated;
  for (const range of ranges) {
    range.anchor = Math.max(0, Math.min(length, range.anchor));
    range.focus = Math.max(0, Math.min(length, range.focus));
  }
  return { edits, ranges };
}
