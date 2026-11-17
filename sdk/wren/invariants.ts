/** Read an invariant of an already constructed Wren runtime or compiler table.
 * This preserves the original value; external payloads need their own shape validation. */
export function defined<T>(value: T | null | undefined, context: string): T {
  if (value === null || value === undefined) throw new Error(`Wren invariant: ${context}`);
  return value;
}
