// Pure text-diffing helpers shared by the string-backed collab bindings
// (Text's textarea, Page's contenteditable HTML). No imports — must load
// cleanly headless under `bun test`.
//
// The "diff" is the minimal single-splice between two strings: walk from
// both ends to find the common prefix + suffix, and everything between is
// one delete + one insert. That's all a debounced editor needs to push
// into a Y.Text; the CRDT handles the merge.

// Compute the minimal splice turning `prev` into `next`. Returns null when
// the strings are identical, else { start, delLen, insStr }.
export function computeTextDiff(prev: string, next: string) {
  if (prev === next) return null;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length,
    endNext = next.length;
  while (
    endPrev > start &&
    endNext > start &&
    prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)
  ) {
    endPrev--;
    endNext--;
  }
  return { start, delLen: endPrev - start, insStr: next.slice(start, endNext) };
}

// Structural shape of a Y.Text-like object this module needs — passed in
// (not imported) so the module stays dependency-free/headless-testable.
// Matches both a real Yjs Y.Text and the test suite's fakeYText.
interface YTextLike {
  delete(index: number, length: number): void;
  insert(index: number, text: string): void;
  // A real Y.Text's `.doc` is nullable until the type is integrated into a
  // document — always set by the time a binding calls this, in practice.
  doc: { transact: (fn: () => void, origin?: string) => void } | null;
}

// Apply the minimal diff between `prev` and `next` to a Y.Text. `yText` is
// passed in (not imported) so this module stays dependency-free.
export function applyTextDiff(yText: YTextLike, prev: string, next: string) {
  const d = computeTextDiff(prev, next);
  if (!d) return;
  yText.doc?.transact(() => {
    if (d.delLen > 0) yText.delete(d.start, d.delLen);
    if (d.insStr) yText.insert(d.start, d.insStr);
  }, "local");
}

// Walk a Y.Text delta event and adjust a [selStart, selEnd] caret so it
// tracks remote edits. Delta ops: { retain }, { insert: <str> }, { delete: <n> }.
type TextDeltaOp =
  | { retain: number; insert?: undefined; delete?: undefined }
  | { insert: string; retain?: undefined; delete?: undefined }
  | { delete: number; retain?: undefined; insert?: undefined };

export function adjustCaretAcrossDelta(selStart: number, selEnd: number, delta: TextDeltaOp[]) {
  let pos = 0;
  let newStart = selStart,
    newEnd = selEnd;
  for (const op of delta) {
    if (op.retain != null) {
      pos += op.retain;
    } else if (op.insert != null) {
      const insLen = typeof op.insert === "string" ? op.insert.length : 1;
      if (pos <= newStart) newStart += insLen;
      if (pos <= newEnd) newEnd += insLen;
      pos += insLen;
    } else if (op.delete != null) {
      const delLen = op.delete;
      if (newStart > pos) newStart = Math.max(pos, newStart - delLen);
      if (newEnd > pos) newEnd = Math.max(pos, newEnd - delLen);
    }
  }
  return [newStart, newEnd];
}
