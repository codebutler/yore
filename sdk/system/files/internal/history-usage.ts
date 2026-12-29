// What the older versions of all files take, and which files they are of.
// Pure: a store says of each version what it is made of.

/** One version, as it is stored. */
export interface VersionSize {
  readonly recordId: string;
  readonly named: boolean;
  /** What it is made of; a part with the same `hash` is stored once. */
  readonly parts: readonly { readonly hash: string; readonly bytes: number }[];
}

/** The versions of one file. */
export interface RecordUsage {
  readonly recordId: string;
  readonly versions: number;
  readonly named: number;
  /** The bytes they take; what two files share is counted with both. */
  readonly bytes: number;
}

export interface VersionsUsage {
  /** The bytes that would be free without the versions that have no name. */
  readonly bytes: number;
  /** The bytes the named ones take. */
  readonly namedBytes: number;
  /** The files, the largest first. */
  readonly records: readonly RecordUsage[];
}

const sum = (sizes: ReadonlyMap<string, number>) => [...sizes.values()].reduce((a, b) => a + b, 0);

export function usageOf(sizes: Iterable<VersionSize>): VersionsUsage {
  const all = new Map<string, number>();
  const ofNamed = new Map<string, number>();
  const records = new Map<
    string,
    { versions: number; named: number; parts: Map<string, number> }
  >();
  for (const { recordId, named, parts } of sizes) {
    let record = records.get(recordId);
    if (!record) records.set(recordId, (record = { versions: 0, named: 0, parts: new Map() }));
    record.versions++;
    if (named) record.named++;
    for (const { hash, bytes } of parts) {
      all.set(hash, bytes);
      record.parts.set(hash, bytes);
      if (named) ofNamed.set(hash, bytes);
    }
  }
  const namedBytes = sum(ofNamed);
  return {
    bytes: sum(all) - namedBytes,
    namedBytes,
    records: [...records]
      .map(([recordId, { versions, named, parts }]) => ({
        recordId,
        versions,
        named,
        bytes: sum(parts),
      }))
      .sort((a, b) => b.bytes - a.bytes || a.recordId.localeCompare(b.recordId)),
  };
}
