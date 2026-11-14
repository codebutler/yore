// Persistence identity belongs to the semantic window, independent of the frame host.
const keys = new WeakMap<object, string | null>();
export function setWindowGeometryKey(window: object, key: string | null): void {
  keys.set(window, key);
}
export function windowGeometryKey(window: object, fallback: string | null): string | null {
  if (!keys.has(window)) return fallback;
  const key = keys.get(window);
  if (key === undefined) throw new Error("Window geometry key registration is missing");
  return key;
}
