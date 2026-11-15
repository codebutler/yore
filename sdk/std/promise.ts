/** Runs an operation immediately, returning a fresh promise for its result.
 * Like an async function before its first await, synchronous throws become
 * rejections; returned thenables are adopted without deferring the operation. */
export function promiseFrom<T>(run: () => T | PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(run());
  });
}

/** Reject with a host or cancellation reason without requiring it to be Error. */
export function rejected<T = never>(reason: unknown): Promise<T> {
  return new Promise<T>((_resolve, reject) => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- This helper intentionally preserves arbitrary host and cancellation reasons.
    reject(reason);
  });
}
