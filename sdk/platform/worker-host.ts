/** Module-worker creation supplied by the desktop host. Workers remain private
 * to the async service clients; applications use those services, not this seam. */
import { terminalWorkerService } from "./terminal/worker-service.ts";
import { webWorker } from "./web-worker.ts";
export interface WorkerHost {
  createModuleWorker(url: URL): Worker;
}

export interface OwnedWorker {
  readonly worker: Worker;
  /** Aborted on disposal or thread exit, including host teardown. */
  readonly signal: AbortSignal;
  /** Idempotent; resolves once the thread has exited. */
  dispose(): Promise<void>;
  /** Ends the thread, and nobody waits for that: it may be in a call that comes
   *  back late or never. Only for one that shares no memory. */
  abandon(): void;
}

interface WorkerScope {
  createModuleWorker(url: URL): OwnedWorker;
}

let current: WorkerScope | null = null;

export function workerHost(): WorkerScope {
  if (!current) throw new Error("Desktop workers are not bound");
  return current;
}

export function bindWorkerHost(host: WorkerHost): () => Promise<void> {
  if (current) throw new Error("Desktop workers are already bound");
  const releaseTerminal = terminalWorkerService.bind(() =>
    webWorker(host.createModuleWorker(new URL("./terminal/worker.ts", import.meta.url))),
  );
  let active = true;
  let closing: Promise<void> | null = null;
  const workers = new Set<OwnedWorker>();
  const scope: WorkerScope = {
    createModuleWorker(url) {
      if (!active) throw new Error("Desktop worker host is released");
      const worker = host.createModuleWorker(url);
      const controller = new AbortController();
      let stopped = false;
      let resolveExited!: () => void;
      const exited = new Promise<void>((resolve) => {
        resolveExited = resolve;
      });
      const cancel = () => {
        worker.onmessage = null;
        worker.onerror = null;
        controller.abort(new Error("Desktop worker terminated"));
      };
      const finish = () => {
        stopped = true;
        cancel();
        workers.delete(owned);
        resolveExited();
      };
      // Bun termination is asynchronous. Register before any work is posted so
      // even an early thread exit settles disposal; browsers terminate at once.
      const awaitsClose = "threadId" in worker;
      if (awaitsClose) worker.addEventListener("close", finish, { once: true });
      const owned: OwnedWorker = {
        worker,
        signal: controller.signal,
        dispose() {
          if (!stopped) {
            stopped = true;
            cancel();
            worker.terminate();
            if (!awaitsClose) finish();
          }
          return exited;
        },
        abandon() {
          void owned.dispose();
          finish();
        },
      };
      workers.add(owned);
      return owned;
    },
  };
  current = scope;
  return () => {
    if (closing) return closing;
    active = false;
    closing = Promise.all([
      releaseTerminal(),
      ...[...workers].map((worker) => worker.dispose()),
    ]).then(() => {
      // A fresh session cannot bind while the old workers can still write to
      // shared memory. Retained scope references also cannot spawn after release.
      if (current === scope) current = null;
    });
    return closing;
  };
}
