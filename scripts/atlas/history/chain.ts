// Joins one layer's dated lines into longer lines at build time: Atack's
// railroads are 84,609 pieces of track averaging two points at the overview
// level, and a map that draws them one by one pays for every piece on every
// year change (Task 12: national paint p95 46 ms, all of it rail). Two
// pieces become one line only where they meet end to end and nothing else
// does:
//  - the shared end point is an end of exactly those two pieces, counted
//    over every piece of the layer whatever its years, so a junction, a
//    branch's start and a crossing always stay a line's end (every level of
//    history.bin keeps a line's ends, so no branch comes loose);
//  - both pieces have identical years (from, until, building), so every
//    point keeps the years it had;
//  - the joined line's box stays within `maxSpan` µdeg each way, so a line
//    stays near the 1° cell it is filed in and a close view does not project
//    a long line it shows a sliver of.
// Nothing is dropped and no point moves: the joined line's segments are the
// pieces' segments. A closed loop of pieces stays closed. Deterministic: the
// result does not depend on the pieces' order or direction. Pure and headless.

import type { HistoryFeature } from "../../../apps/atlas/history/format.ts";

/** The widest and tallest a joined line may be (µdeg): one history.bin cell. */
export const CHAIN_MAX_SPAN = 1_000_000;

type Pt = [number, number];

const before = (a: Pt, b: Pt): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const same = (a: Pt, b: Pt): boolean => a[0] === b[0] && a[1] === b[1];
const key = (p: Pt): string => `${String(p[0])},${String(p[1])}`;
const yearsKey = (f: HistoryFeature): string =>
  `${String(f.from)}|${String(f.until)}|${String(f.building)}`;

/** Lexicographic order of two point lists. */
function compareLines(a: readonly Pt[], b: readonly Pt[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const p = a[i] as Pt;
    const q = b[i] as Pt;
    if (p[0] !== q[0]) return p[0] - q[0];
    if (p[1] !== q[1]) return p[1] - q[1];
  }
  return a.length - b.length;
}

/** `line` in its canonical direction: the smaller end first. */
function canonical(line: Pt[]): Pt[] {
  const a = line[0] as Pt;
  const b = line[line.length - 1] as Pt;
  return before(b, a) ? line.slice().reverse() : line;
}

/**
 * `features` (one layer's) with pieces that meet end to end joined. The
 * output is in a canonical order: by years, then by points.
 */
export function chainLines(
  features: readonly HistoryFeature[],
  maxSpan = CHAIN_MAX_SPAN,
): HistoryFeature[] {
  const layer = features[0]?.layer;
  for (const f of features)
    if (f.layer !== layer)
      throw new Error(`chainLines: layers ${String(layer)} and ${f.layer} mixed`);
  // Canonical pieces in a canonical order, so neither the input's order nor
  // a piece's direction changes the result.
  const pieces = features
    .map((f) => ({ f, line: canonical(f.line), years: yearsKey(f) }))
    .sort((a, b) =>
      a.years < b.years ? -1 : a.years > b.years ? 1 : compareLines(a.line, b.line),
    );
  // Every piece end at each point, over the whole layer.
  const ends = new Map<string, number[]>();
  pieces.forEach((p, i) => {
    for (const pt of [p.line[0] as Pt, p.line[p.line.length - 1] as Pt]) {
      const k = key(pt);
      const list = ends.get(k);
      if (list) list.push(i);
      else ends.set(k, [i]);
    }
  });
  const used = new Uint8Array(pieces.length);
  /** The unused piece `i` may join at `pt`: the only other end there, same years. */
  const partner = (i: number, pt: Pt): number | null => {
    const at = ends.get(key(pt));
    if (!at || at.length !== 2) return null;
    const j = at[0] === i ? at[1] : at[1] === i ? at[0] : undefined;
    if (j === undefined || j === i || used[j]) return null;
    const pi = pieces[i];
    const pj = pieces[j];
    return pi && pj && pi.years === pj.years ? j : null;
  };

  const out: HistoryFeature[] = [];
  for (let s = 0; s < pieces.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const first = pieces[s];
    if (!first) continue;
    let line = first.line.slice();
    let w = Infinity;
    let so = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    const grow = (pts: readonly Pt[]): void => {
      for (const [x, y] of pts) {
        w = Math.min(w, x);
        so = Math.min(so, y);
        e = Math.max(e, x);
        n = Math.max(n, y);
      }
    };
    const fits = (pts: readonly Pt[]): boolean => {
      let a = w;
      let b = so;
      let c = e;
      let d = n;
      for (const [x, y] of pts) {
        a = Math.min(a, x);
        b = Math.min(b, y);
        c = Math.max(c, x);
        d = Math.max(d, y);
      }
      return c - a <= maxSpan && d - b <= maxSpan;
    };
    grow(line);
    // Forward from the last point, then backward from the first. A loop
    // ends where it began: its last piece's partner is used by then.
    for (const forward of [true, false]) {
      const tail: Pt[] = [];
      const head: Pt[] = [];
      let at = forward ? (line[line.length - 1] as Pt) : (line[0] as Pt);
      let cur = s;
      for (;;) {
        const j = partner(cur, at);
        if (j === null) break;
        const pj = pieces[j];
        if (!pj) break;
        // Oriented to leave `at` (forward) or arrive at it (backward).
        const leaves = same(pj.line[0] as Pt, at);
        const pts = leaves ? pj.line : pj.line.slice().reverse();
        if (!fits(pts)) break;
        used[j] = 1;
        grow(pts);
        if (forward) for (let k = 1; k < pts.length; k++) tail.push(pts[k] as Pt);
        else for (let k = 1; k < pts.length; k++) head.push(pts[k] as Pt);
        at = pts[pts.length - 1] as Pt;
        cur = j;
      }
      if (forward) line = line.concat(tail);
      else line = head.reverse().concat(line);
    }
    out.push({ ...first.f, line: canonical(line) });
  }
  return out;
}
