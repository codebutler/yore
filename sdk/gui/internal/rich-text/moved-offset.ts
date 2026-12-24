/** How much text beside a place is looked for to find the place again: this
 *  many letters, then fewer; fewer than `LEAST` say nothing. */
const BESIDE = 64;
const LEAST = 4;

/** Where a place in `before` is in `after`, the same text as others changed it:
 *  behind the same letters, wherever those are now. What came in exactly at the
 *  place comes after it. */
export function movedOffset(before: string, after: string, offset: number): number {
  const at = Math.min(offset, before.length);
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before.charCodeAt(head) === after.charCodeAt(head)) head++;
  if (at <= head) return at;
  let tail = 0;
  while (
    tail < shorter - head &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  )
    tail++;
  if (at >= before.length - tail) return at + after.length - before.length;
  // Changed on both sides of it: the letters beside it say where it is.
  const end = after.length - tail;
  for (let size = BESIDE; size >= LEAST; size /= 2) {
    const left = before.slice(Math.max(0, at - size), at);
    const found = nearest(after, left, at - left.length, end - left.length);
    if (found !== null) return found + left.length;
    const next = nearest(after, before.slice(at, at + size), at, end);
    if (next !== null) return next;
  }
  return Math.min(at, end);
}

/** Where `part` begins in `text`, as near to `wanted` as it is there, at `last`
 *  at the latest. */
function nearest(text: string, part: string, wanted: number, last: number): number | null {
  if (part.length < LEAST || last < 0) return null;
  const from = Math.max(0, Math.min(wanted, last));
  const behind = text.indexOf(part, from);
  const ahead = text.lastIndexOf(part, from);
  const isBehind = behind >= 0 && behind <= last;
  if (ahead < 0) return isBehind ? behind : null;
  return isBehind && behind - from < from - ahead ? behind : ahead;
}
