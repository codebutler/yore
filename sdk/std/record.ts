/** Read a possibly absent dictionary key without changing bracket-access
 * semantics. Present entries still have the dictionary's declared value type. */
export function propertyAt<T>(values: Readonly<Record<string, T>>, key: string): T | undefined {
  return values[key];
}

/** Admit a plain record boundary without assigning unknown input a schema. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
