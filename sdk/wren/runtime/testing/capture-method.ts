/** Capture a method before installing a spy. The caller must apply this saved
 * method to the actual receiver, rather than binding every call to a prototype. */
export function captureMethod<T, K extends keyof T>(owner: T, key: K): T[K] {
  return owner[key];
}
