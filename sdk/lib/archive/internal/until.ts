import { promiseFrom } from "../../../std/promise.ts";

/** The result of `work`, or a rejection with `reason()` as soon as `signal`
 *  aborts. The work itself is not stopped: a closed backend never answers, so
 *  nothing may wait on it alone. */
export function untilAborted<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
  reason: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => {
      reject(reason());
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    promiseFrom(work)
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener("abort", stop);
      });
  });
}
