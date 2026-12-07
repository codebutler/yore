// scripts/atlas/tiger/dime-overview.ts
// The 1980 DIME disc's overview lines (routing/lines.bin, drawn from z4 to
// z9): its own major streets (the "DIME-P", "DIME-S" and "DIME-A" draw
// codes, dime-assemble.ts `dimeDrawCode`), stitched into long lines. A DIME
// street is one block, a straight node-to-node segment; lines.bin simplifies
// each line on its own, so 300,000 one-block lines would draw as 300,000
// specks. Segments of one street (one key: state, code and name) are joined
// end to end wherever exactly two of them meet; a junction of three or more,
// or a gap, ends a line. Never anything but the disc's own streets.
// Pure and headless.

import type { LineClass } from "../../../apps/atlas/tiger/lines.ts";

/** One major street segment as filed: µdeg points, its stitching key and draw class. */
export interface OverviewSegment {
  key: string;
  cls: LineClass;
  pts: [number, number][];
}

export interface OverviewLine {
  cls: LineClass;
  pts: [number, number][];
}

export interface SequencedOverviewSegment extends OverviewSegment {
  seq: number;
}

export interface SequencedOverviewLine {
  first: number;
  line: OverviewLine;
}

const pk = (p: [number, number]): string => `${String(p[0])},${String(p[1])}`;

/**
 * Joins `segments` into lines per key while preserving each stitched line's
 * minimum input `seq`, so key-sharded passes can re-merge into global input
 * order without holding every segment in memory at once.
 */
export function stitchOverviewOrdered(
  segments: readonly SequencedOverviewSegment[],
): SequencedOverviewLine[] {
  const byKey = new Map<string, number[]>();
  segments.forEach((s, i) => {
    const list = byKey.get(s.key);
    if (list) list.push(i);
    else byKey.set(s.key, [i]);
  });
  const out: SequencedOverviewLine[] = [];
  for (const ids of byKey.values()) {
    const at = new Map<string, number[]>();
    for (const i of ids) {
      const s = segments[i];
      if (!s || s.pts.length < 2) continue;
      for (const p of [s.pts[0], s.pts[s.pts.length - 1]]) {
        if (!p) continue;
        const k = pk(p);
        const list = at.get(k);
        if (list) list.push(i);
        else at.set(k, [i]);
      }
    }
    const used = new Set<number>();
    /** The other unused segment at point `p` when exactly two meet there. */
    const next = (p: [number, number], from: number): number | null => {
      const list = at.get(pk(p)) ?? [];
      if (list.length !== 2) return null;
      const o = list[0] === from ? list[1] : list[0];
      return o === undefined || used.has(o) ? null : o;
    };
    /** Segment i's points oriented to start at `p`. */
    const from = (i: number, p: [number, number]): [number, number][] => {
      const pts = segments[i]?.pts ?? [];
      return pk(pts[0] ?? p) === pk(p) ? pts : [...pts].reverse();
    };
    for (const i of ids) {
      const s = segments[i];
      if (!s || s.pts.length < 2 || used.has(i)) continue;
      used.add(i);
      let pts = [...s.pts];
      // Forward from the end, then backward from the start.
      for (let dir = 0; dir < 2; dir++) {
        let cur = i;
        for (;;) {
          const end = pts[pts.length - 1];
          if (!end) break;
          const n = next(end, cur);
          if (n === null) break;
          used.add(n);
          pts = pts.concat(from(n, end).slice(1));
          cur = n;
        }
        pts.reverse();
      }
      out.push({ first: s.seq, line: { cls: s.cls, pts } });
    }
  }
  out.sort((a, b) => a.first - b.first);
  return out;
}

/**
 * The segments joined into lines, per key. Each segment is used once; a
 * line runs through every point where its key's segments meet exactly two
 * at a time. Output order follows the input (first segment of each line),
 * so the same input gives the same lines.
 */
export function stitchOverview(segments: readonly OverviewSegment[]): OverviewLine[] {
  return stitchOverviewOrdered(segments.map((s, seq) => ({ ...s, seq }))).map((o) => o.line);
}
