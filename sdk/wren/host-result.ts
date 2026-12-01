// A synchronous host answer stays synchronous. Native promises keep their
// continuation; cross-realm promises and thenables are adopted on a microtask.
export function mapHostResult<T>(value: unknown, fulfilled: (value: unknown) => T): T | Promise<T> {
  if (value instanceof Promise) return value.then((answer) => fulfilled(answer));
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    return fulfilled(value);
  // Read once: a then getter may have effects or throw on its next read.
  const then = (value as { then?: unknown }).then;
  if (typeof then !== "function") return fulfilled(value);
  return new Promise<unknown>((resolve, reject) => {
    queueMicrotask(() => {
      try {
        then.call(value, resolve, reject);
      } catch (error) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A thenable that throws rejects with exactly what it threw, as await does.
        reject(error);
      }
    });
  }).then((answer) => fulfilled(answer));
}
