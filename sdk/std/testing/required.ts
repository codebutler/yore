/** Read a required fixture value without erasing an absent test setup result. */
export function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

/** Check a stable data-property fixture capability while retaining its receiver.
 * Not for getters or proxies: checking and then accessing reads the property twice. */
export function requiredProperty<T extends object, K extends keyof T>(
  object: T,
  key: K,
  message: string,
): T & { [P in K]-?: NonNullable<T[P]> } {
  required(object[key], message);
  // The checked property remains on the same object; no function is extracted.
  return object as T & { [P in K]-?: NonNullable<T[P]> };
}
