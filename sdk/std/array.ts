/** Read an index which may be absent. Unlike `.at`, negative indices do not
 * wrap around; this retains ordinary bracket access, including sparse arrays. */
export function itemAt<T>(values: ArrayLike<T>, index: number): T | undefined {
  return values[index];
}

/** Read a present array item, preserving a present `undefined` value. */
export function requiredItem<T>(values: readonly T[], index: number): T {
  if (!Number.isInteger(index) || index < 0 || index >= values.length || !(index in values))
    throw new RangeError(`Required array item is absent at index ${String(index)}.`);
  // The bounds and presence checks above prove the bracket read is an item;
  // unlike a value check, this keeps an explicit `undefined` as valid data.
  return values[index] as T;
}

/** The runtime Array guard without introducing any-typed elements at a data boundary. */
export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}
