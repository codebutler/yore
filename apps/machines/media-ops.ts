// media-ops.ts — small DOM-free helpers for Machines removable-media control.
// Backends use the queue to keep insert/eject requests in command order; the
// manager uses the state tracker so the CD menu reflects only confirmed swaps.

export interface AsyncOperationQueue {
  enqueue<T>(op: () => Promise<T>): Promise<T>;
}

export function createAsyncOperationQueue(): AsyncOperationQueue {
  let tail: Promise<unknown> | null = null;
  return {
    enqueue<T>(op: () => Promise<T>): Promise<T> {
      let run: Promise<T>;
      if (tail) {
        run = tail.catch(() => undefined).then(op);
      } else {
        try {
          run = op();
        } catch (err) {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Match queued failures by preserving the operation's original rejection reason.
          run = Promise.reject(err);
        }
      }
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

export type CdMediaState = "empty" | "inserted";

export function nextCdMediaState(current: CdMediaState, op: "insert" | "eject"): CdMediaState {
  if (op === "insert") return "inserted";
  return current === "inserted" ? "empty" : current;
}
