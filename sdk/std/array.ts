/** Read an index which may be absent. Unlike `.at`, negative indices do not
 * wrap around; this retains ordinary bracket access, including sparse arrays. */
export function itemAt<T>(values: ArrayLike<T>, index: number): T | undefined {
  return values[index];
}

/** The runtime Array guard without introducing any-typed elements at a data boundary. */
export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}
