// Pure text-diffing helpers shared by the string-backed collab bindings
// (Text's textarea, Page's contenteditable HTML). No imports — must load
// cleanly headless under `bun test`.
//
// The "diff" is the minimal single-splice between two strings: walk from
// both ends to find the common prefix + suffix, and everything between is
// one delete + one insert. That's all a debounced editor needs to push
// into a Y.Text; the CRDT handles the merge.

import { requiredItem } from "../../../std/array.ts";

function requiredFrontierItem(items: Int32Array, index: number): number {
  const value = items[index];
  if (value === undefined)
    throw new Error(`Text diff frontier invariant failed at ${String(index)}.`);
  return value;
}

/** Whether `index` lies inside one character of `text` that takes two units (an
 *  emoji). Yjs puts U+FFFD in place of both halves of one cut there. */
function isInsidePair(text: string, index: number): boolean {
  return (text.codePointAt(index - 1) ?? 0) > 0xffff;
}

// Compute the minimal splice turning `prev` into `next`. Returns null when
// the strings are identical, else { start, delLen, insStr }. It never cuts a
// character in two.
export function computeTextDiff(prev: string, next: string) {
  if (prev === next) return null;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start > 0 && (isInsidePair(prev, start) || isInsidePair(next, start))) start--;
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
  const isCut =
    (endPrev > start && isInsidePair(prev, endPrev)) ||
    (endNext > start && isInsidePair(next, endNext));
  if (isCut) {
    endPrev++;
    endNext++;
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
    } else if ("delete" in op && typeof op.delete === "number") {
      const delLen = op.delete;
      if (newStart > pos) newStart = Math.max(pos, newStart - delLen);
      if (newEnd > pos) newEnd = Math.max(pos, newEnd - delLen);
    }
  }
  return [newStart, newEnd];
}

// ── Token splices (code) ─────────────────────────────────────────────────
//
// A program edit made by the app rather than typed (a control renamed, so its
// handlers are; a handler stub inserted) touches a few words scattered through
// the text. One prefix/suffix splice would replace everything between the
// first and last of them, deleting and re-inserting whatever a peer is typing
// in between. These splices change only the tokens that changed: a Myers diff
// over identifier / whitespace / punctuation tokens, so a renamed identifier
// is one whole-word replacement and the rest of the text is left alone.

export interface TextSplice {
  /** Offset in the OLD text. */
  readonly at: number;
  readonly del: number;
  readonly ins: string;
}

const TOKEN = /[A-Za-z0-9_]+|\s+|[\uD800-\uDBFF][\uDC00-\uDFFF]|[^A-Za-z0-9_\s]/g;

export function codeTokens(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

/** The edit script turning token list `a` into `b` (Myers, O((N+M)·D)), as
 *  [kind, index] pairs in order, or null when it needs more than `maxEdits`
 *  edits (the caller then falls back to one splice). */
function myers(a: readonly string[], b: readonly string[], maxEdits: number) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxEdits);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d ||
        (k !== d &&
          requiredFrontierItem(v, offset + k - 1) < requiredFrontierItem(v, offset + k + 1))
          ? requiredFrontierItem(v, offset + k + 1)
          : requiredFrontierItem(v, offset + k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && requiredItem(a, x) === requiredItem(b, y)) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(next);
        return backtrack(trace, offset, n, m);
      }
    }
    v = next;
  }
  return null;
}

/** One step of an edit script: keep or delete `a[index]`, or insert `b[index]`. */
export type SequenceStep = readonly ["keep" | "del" | "ins", number];
type Step = SequenceStep;

function backtrack(trace: Int32Array[], offset: number, n: number, m: number): Step[] {
  const out: Step[] = [];
  let x = n;
  let y = m;
  // trace[d] is V before round d; trace[d + 1] is V after it.
  for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
    const v = requiredItem(trace, d);
    const k = x - y;
    const down =
      k === -d ||
      (k !== d &&
        requiredFrontierItem(v, offset + k - 1) < requiredFrontierItem(v, offset + k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : requiredFrontierItem(v, offset + prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push(["keep", --x]);
      y--;
    }
    if (d === 0) break;
    if (down) out.push(["ins", --y]);
    else out.push(["del", --x]);
  }
  while (x > 0 && y > 0) {
    out.push(["keep", --x]);
    y--;
  }
  return out.reverse();
}

/** The shortest edit script turning `a` into `b` (for ordered id lists as
 *  much as for tokens). Never null: the limit is the lists' total length. */
export function diffSequence(a: readonly string[], b: readonly string[]): SequenceStep[] {
  return myers(a, b, a.length + b.length) ?? [];
}

/** The splices turning `prev` into `next`, changing only the tokens that
 *  differ. Ordered by offset; apply them from the last to the first. */
export function tokenSplices(prev: string, next: string, maxEdits = 2000): TextSplice[] {
  if (prev === next) return [];
  const a = codeTokens(prev);
  const b = codeTokens(next);
  // Trim the common ends first: most edits are small and local.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tailA = a.length;
  let tailB = b.length;
  while (tailA > head && tailB > head && a[tailA - 1] === b[tailB - 1]) {
    tailA--;
    tailB--;
  }
  const midA = a.slice(head, tailA);
  const midB = b.slice(head, tailB);
  let at = 0;
  for (let i = 0; i < head; i++) at += requiredItem(a, i).length;
  const script = myers(midA, midB, maxEdits);
  if (!script) {
    const del = midA.join("").length;
    return [{ at, del, ins: midB.join("") }];
  }
  const out: TextSplice[] = [];
  let open: { at: number; del: number; ins: string } | null = null;
  for (const [kind, index] of script) {
    if (kind === "keep") {
      if (open) out.push(open);
      open = null;
      at += requiredItem(midA, index).length;
    } else if (kind === "del") {
      open ??= { at, del: 0, ins: "" };
      open.del += requiredItem(midA, index).length;
      at += requiredItem(midA, index).length;
    } else {
      open ??= { at, del: 0, ins: "" };
      open.ins += requiredItem(midB, index);
    }
  }
  if (open) out.push(open);
  return out;
}

/** An edit of more words than this goes in as one piece: the search for the
 *  places grows with their square. */
const WORD_EDITS = 500;

/** The splices of an edit in a text of words, in as many places as it was made.
 *  Ordered by offset; none lies inside a word that only grew or shrank. */
export function wordSplices(prev: string, next: string): TextSplice[] {
  const whole = computeTextDiff(prev, next);
  if (!whole) return [];
  const { start, delLen, insStr } = whole;
  const splices =
    delLen && insStr
      ? tokenSplices(prev.slice(start, start + delLen), insStr, WORD_EDITS)
      : [{ at: 0, del: delLen, ins: insStr }];
  return splices.map((splice) => ({ ...splice, at: splice.at + start }));
}

/** Apply the edit from `prev` to `next` to a Y.Text in as many places as it was
 *  made: what others write between two of them stays where it is. */
export function applyWordDiff(yText: YTextLike, prev: string, next: string): void {
  const splices = wordSplices(prev, next);
  if (!splices.length) return;
  yText.doc?.transact(() => {
    applyTokenSplices(yText, splices);
  }, "local");
}

/** Apply `tokenSplices(prev, next)` to a Y.Text holding `prev`. The caller
 *  owns the transaction (and so its origin). */
export function applyTokenSplices(
  yText: Pick<YTextLike, "delete" | "insert">,
  splices: readonly TextSplice[],
): void {
  for (let i = splices.length - 1; i >= 0; i--) {
    const s = requiredItem(splices, i);
    if (s.del > 0) yText.delete(s.at, s.del);
    if (s.ins) yText.insert(s.at, s.ins);
  }
}
