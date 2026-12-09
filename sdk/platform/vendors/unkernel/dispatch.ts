import {
  ImageUnavailableError,
  UnsupportedJspiError,
  type FromWorker,
  type WorkerRequest,
} from "./protocol.ts";

export function failureMessage(m: WorkerRequest, err: unknown): FromWorker {
  if ("id" in m) return { t: "pty-exit", id: m.id, code: -1 };
  const code =
    err instanceof UnsupportedJspiError
      ? ("unsupported-jspi" as const)
      : err instanceof ImageUnavailableError
        ? ("image-unavailable" as const)
        : undefined;
  return {
    t: "error",
    op: m.t,
    ...(code ? { code } : {}),
    message: err instanceof Error ? err.message : String(err),
  };
}

export function createDispatcher(
  handle: (m: WorkerRequest) => Promise<void>,
  failed: (m: WorkerRequest, err: unknown) => void,
) {
  let control = Promise.resolve();
  const terminals = new Map<number, Promise<void>>();
  return (m: WorkerRequest): Promise<void> => {
    const run = () => handle(m);
    const fail = (err: unknown) => {
      failed(m, err);
    };
    if (!("id" in m)) {
      control = control.then(run).catch(fail);
      return control;
    }
    // Publish the open as the first operation for its terminal immediately,
    // so input arriving during the handshake follows it in wire order.
    const previous = terminals.get(m.id);
    const ready = m.t === "pty-open" ? Promise.all([control, previous]) : Promise.resolve(previous);
    const next = ready.then(run).catch(fail);
    terminals.set(m.id, next);
    if (m.t === "pty-open") control = next;
    return next.then(() => {
      if (terminals.get(m.id) === next) terminals.delete(m.id);
    });
  };
}
