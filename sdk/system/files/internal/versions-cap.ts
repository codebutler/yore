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
}

/** The versions in the order they may go: the oldest first across all files,
 *  each file's newest last of its own, and only once nothing else can go.
 *  One that is over `most` by itself goes before all others: it would only push
 *  them out. One with a name never goes. */
export function lettingGoOrder(rows: readonly CapRow[], most = Infinity): number[] {
  const oldestFirst = [...rows].sort((a, b) => a.ts - b.ts || a.vid - b.vid);
  // The one version of each file that stays longest: a named one stays anyway.
  const last = new Map<string, number>();
  const named = new Set<string>();
  for (const row of oldestFirst) {
    if (row.label) named.add(row.recordId);
    else last.set(row.recordId, row.vid);
  }
  const tooLarge: number[] = [];
  const first: number[] = [];
  const then: number[] = [];
  for (const row of oldestFirst) {
    if (row.label) continue;
    if ((row.held ?? 0) > most) {
      tooLarge.push(row.vid);
      continue;
    }
    const only = !named.has(row.recordId) && last.get(row.recordId) === row.vid;
    (only ? then : first).push(row.vid);
  }
  return [...tooLarge, ...first, ...then];
}
