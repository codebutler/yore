// What the version store of real files lets go when it is over its size for
// all files together. (Each file's own retention is versions-policy.ts.)
// Pure.

/** The most the kept versions of all files take together, as stored. */
export const VERSIONS_CAP = 2 * 1024 * 1024 * 1024;

export interface CapRow {
  readonly vid: number;
  readonly recordId: string;
  /** When its content was written. */
  readonly ts: number;
  readonly label?: string | null;
  /** What its clone holds, for one that is kept as one. */
  readonly held?: number;
  /** That is just what its file holds now: it is no earlier version. */
  readonly live?: boolean;
}

/** The part of the limit that clones may take from other versions. */
const CLONES_PART = 1 / 4;

/** The versions in the order they may go: the oldest first across all files,
 *  each file's newest last of its own, and only once nothing else can go. Where
 *  that one is what the file holds now, so does the one before it.
 *
 *  A clone is large, and must not cost all other files their versions: as long
 *  as clones hold more than their part of `most`, they go before all others, one
 *  that is over `most` by itself first. One with a name never goes. */
export function lettingGoOrder(rows: readonly CapRow[], most = Infinity): number[] {
  const oldestFirst = [...rows].sort((a, b) => a.ts - b.ts || a.vid - b.vid);
  // The one version of each file that stays longest: a named one stays anyway.
  const last = new Map<string, CapRow>();
  const lasting = new Set<number>();
  const named = new Set(oldestFirst.flatMap((row) => (row.label ? [row.recordId] : [])));
  for (const row of [...oldestFirst].reverse()) {
    if (named.has(row.recordId)) continue;
    const later = last.get(row.recordId);
    if (later && !later.live) continue;
    last.set(row.recordId, row);
    lasting.add(row.vid);
  }
  const unnamed = oldestFirst.filter((row) => !row.label);
  const inOrder = [
    ...unnamed.filter(({ vid }) => !lasting.has(vid)),
    ...unnamed.filter(({ vid }) => lasting.has(vid)),
  ];
  const heldBy = (row: CapRow) => row.held ?? 0;
  let held = unnamed.reduce((sum, row) => sum + heldBy(row), 0);
  const before = new Set<number>();
  const clones = inOrder.filter((row) => heldBy(row) > 0);
  for (const row of [
    ...clones.filter((one) => heldBy(one) > most),
    ...clones.filter((one) => heldBy(one) <= most),
  ]) {
    if (held <= most * CLONES_PART) break;
    before.add(row.vid);
    held -= heldBy(row);
  }
  return [...before, ...inOrder.map(({ vid }) => vid).filter((vid) => !before.has(vid))];
}
