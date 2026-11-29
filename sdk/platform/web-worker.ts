/** Browser/Bun realization. Native scriptc still needs its worker_threads
 * adapter; importing this file is deliberately confined to host entry points. */
import type { HostWorker } from "./host-worker.ts";
import type { WorkerScope } from "./worker-scope.ts";

/** A concrete protocol adapter may serialize its native attachment here.
 * The shared HostWorker still accepts only its declared message and byte
 * transfers, and serialization runs inside the same live-worker guard.
 * `callbacks` preserves exclusive callback ownership for the legacy module
 * worker factory; other adapters coexist with raw event listeners. */
export function webWorker<Out, In>(
  raw: Worker,
  send: (message: Out, transfer: readonly ArrayBuffer[]) => void = (message, transfer) => {
    raw.postMessage(message, [...transfer]);
  },
  delivery: "events" | "callbacks" = "events",
): HostWorker<Out, In> {
  const messages = new Set<(message: In) => void>();
  const errors = new Set<(error: unknown) => void>();
  const exits = new Set<() => void>();
  let stopped = false;
  let terminating = false;
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const message = (event: MessageEvent<In>) => {
    if (!terminating) for (const listener of messages) listener(event.data);
  };
  const error = (event: ErrorEvent) => {
    if (!errors.size) return;
    event.preventDefault();
    for (const listener of errors)
      listener(event.error ?? new Error(event.message || "worker failed"));
  };
  const messageError = () => {
    for (const listener of errors) listener(new Error("worker message could not be decoded"));
  };
  const finish = () => {
    if (stopped) return;
    stopped = true;
    if (delivery === "events") {
      raw.removeEventListener("message", message);
      raw.removeEventListener("error", error);
      raw.removeEventListener("messageerror", messageError);
    } else {
      raw.onmessage = null;
      raw.onerror = null;
      raw.onmessageerror = null;
    }
    if (awaitsClose) raw.removeEventListener("close", finish);
    messages.clear();
    errors.clear();
    resolveExit();
    for (const listener of exits) listener();
    exits.clear();
  };
  // Bun emits close after the thread has really stopped. Browser termination
  // is synchronous, and the worker programs migrated here do not self-close.
  const awaitsClose = "threadId" in raw;
  if (delivery === "events") {
    raw.addEventListener("message", message);
    raw.addEventListener("error", error);
    raw.addEventListener("messageerror", messageError);
  } else {
    raw.onmessage = message;
    raw.onerror = error;
    raw.onmessageerror = messageError;
  }
  if (awaitsClose) raw.addEventListener("close", finish);
  const worker: HostWorker<Out, In> = {
    postMessage(value, transfer = []) {
      if (terminating || stopped) throw new Error("worker has exited");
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
      if (!terminating && !stopped) {
        terminating = true;
        raw.terminate();
        if (!awaitsClose) finish();
      }
      return exited;
    },
  };
  return worker;
}

/** Construct only inside a browser/Bun worker entry, after its modules load. */
export function webWorkerScope<In, Out>(): WorkerScope<In, Out> {
  return {
    postMessage(message, transfer = []) {
      self.postMessage(message, { transfer: [...transfer] });
    },
    onMessage(listener) {
      const receive = (event: MessageEvent<In>) => {
        listener(event.data);
      };
      self.addEventListener("message", receive);
      return () => {
        self.removeEventListener("message", receive);
      };
    },
  };
}
