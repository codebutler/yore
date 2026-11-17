/** Read a required value from a constructed platform object or dense table.
 * Optional wire fields and collections that store null/undefined need their own admission. */
export function requiredValue<T>(value: T | null | undefined, context: string): T {
  if (value === null || value === undefined) throw new Error(`Platform invariant: ${context}`);
  return value;
}
