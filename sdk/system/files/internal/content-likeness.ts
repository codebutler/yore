// Whether two contents are one document at two times: most of what is in the
// longer one is in the other too. Pure. Used where a new file has the name of
// one that is gone, and nothing else says which it is.

/** The bytes looked at together. */
const WINDOW = 12;
/** A longer content is told by a part of its windows, chosen by what is in
 *  them, so the same ones are chosen in both. */
const WHOLE = 64 * 1024;
const ONE_IN = 16;

/** Which windows of `bytes` there are, by a hash. */
function windowsOf(bytes: Uint8Array, sample: boolean): Set<number> {
  const found = new Set<number>();
  for (let at = 0; at + WINDOW <= bytes.length; at++) {
    let hash = 0x811c9dc5;
    for (let i = at; i < at + WINDOW; i++) hash = Math.imul(hash ^ (bytes[i] ?? 0), 0x01000193);
    hash ^= hash >>> 15;
    if (!sample || (hash & (ONE_IN - 1)) === 0) found.add(hash >>> 0);
  }
  return found;
}

export function sameDocument(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length === b.length && a.every((byte, i) => byte === b[i])) return a.length > 0;
  const sample = Math.max(a.length, b.length) > WHOLE;
  const [one, other] = [windowsOf(a, sample), windowsOf(b, sample)];
  const [less, more] = one.size < other.size ? [one, other] : [other, one];
  let shared = 0;
  for (const window of less) if (more.has(window)) shared++;
  return more.size > 0 && shared * 2 >= more.size;
}
