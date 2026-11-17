// Node-compatible worker_threads realization. Keep new Worker's literal URL
// in the composition root so scriptc can discover and compile each entry.
import { parentPort, type Worker } from "node:worker_threads";
import type { HostWorker } from "../../sdk/platform/host-worker.ts";
import type { WorkerScope } from "../../sdk/platform/worker-scope.ts";

export function nodeWorker<Out, In>(
  raw: Worker,
  send: (message: Out, transfer: readonly ArrayBuffer[]) => void = (message, transfer) => {
    raw.postMessage(message, [...transfer]);
  },
): HostWorker<Out, In> {
  const messages = new Set<(message: In) => void>();
  const errors = new Set<(error: unknown) => void>();
  const exits = new Set<() => void>();
  let stopped = false;
  let termination: Promise<void> | null = null;
  const message = (value: In) => {
    if (!termination) for (const listener of messages) listener(value);
  };
  const error = (value: unknown) => {
    for (const listener of errors) listener(value);
  };
  const messageError = () => {
    error(new Error("worker message could not be decoded"));
  };
  const finish = () => {
    if (stopped) return;
    stopped = true;
    raw.off("message", message);
    raw.off("error", error);
    raw.off("messageerror", messageError);
    raw.off("exit", finish);
    messages.clear();
    errors.clear();
    for (const listener of exits) listener();
    exits.clear();
  };
  raw.on("message", message);
  raw.on("error", error);
  raw.on("messageerror", messageError);
  raw.on("exit", finish);
  return {
    postMessage(value, transfer = []) {
      if (termination || stopped) throw new Error("worker has exited");
      send(value, transfer);
    },
    onMessage(listener) {
      messages.add(listener);
      return () => {
        messages.delete(listener);
      };
    },
    onError(listener) {
      errors.add(listener);
      return () => {
        errors.delete(listener);
      };
    },
    onExit(listener) {
      if (stopped) listener();
      else exits.add(listener);
      return () => {
        exits.delete(listener);
      };
    },
    terminate() {
      // Publish the pending promise before invoking the host, so reentrant
      // teardown cannot start another termination. Resolve after actual exit.
      termination ??= Promise.resolve().then(async () => {
        if (!stopped) await raw.terminate();
        finish();
      });
      return termination;
    },
  };
}

/** Construct in the worker entry, after binding that realm's native hosts. */
export function nodeWorkerScope<In, Out>(): WorkerScope<In, Out> {
  const port = parentPort;
  if (!port) throw new Error("worker parent port unavailable");
  return {
    postMessage(message, transfer = []) {
      port.postMessage(message, [...transfer]);
    },
    onMessage(listener) {
      port.on("message", listener);
      return () => {
        port.off("message", listener);
      };
    },
  };
}
