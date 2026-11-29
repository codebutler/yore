// must.ts — reads the caller knows are present, as checks instead of `!`.
//
// A routing graph, a typed-array node table and the lists built from them
// are indexed in tight loops; each read is in range by construction. These
// say so at the read and throw (naming what was missing) if that ever stops
// being true, where a non-null assertion would carry `undefined` on.

/** `values[index]`, which the caller knows is present. */
export function atIndex<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`Atlas: index ${String(index)} is out of range`);
  return value;
}

/** A value the caller knows is there: a Map entry it put, an item it found. */
export function must<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`Atlas: ${what} is missing`);
  return value;
}
