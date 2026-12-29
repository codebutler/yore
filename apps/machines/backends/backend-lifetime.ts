import { AsyncRetirement } from "../../../sdk/std/async-retirement.ts";

// Preserve the real host's termination completion without changing worker
// construction or promising a separate thread-exit signal on hosts without one.
export type BackendWorker = Omit<Worker, "terminate"> & { terminate(): void | Promise<void> };

export function createBackendLifetime() {
  const retirement = new AsyncRetirement();
  const returned = new Set<Promise<unknown>>();
  let active = true;
  let completion: Promise<void> | null = null;
  return {
    isActive: () => active,
    // Direct media/save RPCs keep their existing caller's error policy. Join
    // their work without reporting the same rejection again from destroy.
    returned<T>(work: Promise<T>): Promise<T> {
      returned.add(work);
      void work.then(
        () => returned.delete(work),
        () => returned.delete(work),
      );
      return work;
    },
    own(work: Promise<unknown>): void {
      retirement.own(work);
    },
    close(cleanup: () => unknown): Promise<void> {
      if (completion) return completion;
      const settle: { resolve?: () => void; reject?: (error: unknown) => void } = {};
      const receipt = new Promise<void>((resolve, reject) => {
        settle.resolve = resolve;
        settle.reject = reject;
      });
      completion = receipt;
      active = false;
      const resolve = settle.resolve,
        reject = settle.reject;
      if (!resolve || !reject) throw new Error("Backend retirement was not initialized");
      let failed = false;
      let primary: unknown;
      try {
        const result = cleanup();
        if (result instanceof Promise) retirement.own(result);
      } catch (error) {
        failed = true;
        primary = error;
      }
      const settled = async () => {
        // A host callback may call close before returning the native completion
        // its caller will immediately own. Admit that same synchronous turn.
        await Promise.resolve();
        while (returned.size) await Promise.allSettled(returned);
        await retirement.settled();
      };
      settled().then(
        () => {
          if (failed) reject(primary);
          else resolve();
        },
        (error: unknown) => {
          if (failed && primary !== error)
            reject(new AggregateError([primary, error], "Backend cleanup and retirement failed"));
          else reject(error);
        },
      );
      return receipt;
    },
  };
}

/** `work`, or a rejection as soon as `signal` aborts. */
export function unlessAborted<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      reject(new Error("The start was cancelled"));
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    void work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}

/** Keep synchronous steps eager, await their actual native completions in
 * order, and still attempt later cleanup after a failed step. */
export async function runBackendCleanup(steps: readonly (() => unknown)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      const completion = step();
      if (completion instanceof Promise) await completion;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Backend cleanup failed");
}

/** Preserve destroy-message / one-second fallback ordering, then join the
 * original terminate return with the worker as its receiver. */
export async function retireBackendWorker(worker: BackendWorker, timeoutMs = 1000): Promise<void> {
  await runBackendCleanup([
    () =>
      new Promise<void>((resolve, reject) => {
        let finished = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const isFinished = () => finished;
        const finish = () => {
          if (finished) return;
          finished = true;
          if (timer !== undefined) clearTimeout(timer);
          worker.removeEventListener("message", onDestroyed);
          resolve();
        };
        const onDestroyed = (event: MessageEvent<unknown>) => {
          const data = event.data;
          if (
            typeof data === "object" &&
            data !== null &&
            "type" in data &&
            data.type === "destroyed"
          )
            finish();
        };
        worker.addEventListener("message", onDestroyed);
        try {
          worker.postMessage({ type: "destroy" });
          if (!isFinished()) timer = setTimeout(finish, timeoutMs);
        } catch (error) {
          worker.removeEventListener("message", onDestroyed);
          finished = true;
          // Preserve a native postMessage failure, including a raw host reason.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      }),
    () => worker.terminate(),
  ]);
}
