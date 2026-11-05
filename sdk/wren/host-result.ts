// Host implementations may return values, native promises, or thenables
// (including promises from another realm). Only the latter need a microtask.
export function isHostPromise(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

export function mapHostResult<T>(value: unknown, fulfilled: (value: unknown) => T): T | Promise<T> {
  return isHostPromise(value) ? Promise.resolve(value).then(fulfilled) : fulfilled(value);
}
