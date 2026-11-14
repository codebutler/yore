/** Runs an operation immediately, returning a fresh promise for its result.
 * Like an async function before its first await, synchronous throws become
 * rejections; returned thenables are adopted without deferring the operation. */
export function promiseFrom<T>(run: () => T | PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(run());
  });
}
