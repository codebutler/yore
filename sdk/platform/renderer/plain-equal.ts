/**
 * Structural equality for plain retained values (layout, paint and typography
 * state): primitives, arrays and plain objects. No allocation, so it is cheap
 * enough to guard every per-flush native mutation.
 *
 * `undefined` properties count as absent, matching how the resolved states
 * are built with spreads — `{ a: 1, b: undefined }` equals `{ a: 1 }`. NaN
 * equals NaN, so an invalid value that was rejected once stays rejected
 * rather than being treated as a change.
 */
export function plainEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!plainEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  let count = 0;
  for (const key in left) {
    const value = left[key];
    if (value === undefined) continue;
    count++;
    if (!plainEqual(value, right[key])) return false;
  }
  for (const key in right) if (right[key] !== undefined) count--;
  return count === 0;
}

/**
 * A deep copy of a plain retained value, for remembering what was applied:
 * callers may mutate their state objects in place, so a kept reference would
 * always compare equal to itself.
 */
export function plainClone<T>(value: T): T {
  return clonePlainValue(value) as T;
}

function clonePlainValue(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(clonePlainValue);
  const copy: Record<string, unknown> = {};
  for (const key in value as Record<string, unknown>)
    copy[key] = clonePlainValue((value as Record<string, unknown>)[key]);
  return copy;
}
