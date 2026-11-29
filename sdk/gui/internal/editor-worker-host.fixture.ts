import { workerService, type HostWorker } from "../../platform/host-worker.ts";

/** Controlled transport, with the same owned lifecycle as a production host. */
export function controlledEditorWorker<Out, In>(
  terminate: () => Promise<void> = () => Promise.resolve(),
) {
  const sent: Out[] = [];
  const messages = new Set<(value: In) => void>();
  const errors = new Set<(error: unknown) => void>();
  const exits = new Set<() => void>();
  const service = workerService<Out, In>("editor fixture");
  const worker: HostWorker<Out, In> = {
    postMessage(value) {
      sent.push(value);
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
      exits.add(listener);
      return () => {
        exits.delete(listener);
      };
    },
    terminate,
  };
  const release = service.bind(() => worker);
  return {
    worker,
    sent,
    release,
    spawn: () => service.create(),
    deliver(value: In) {
      for (const listener of messages) listener(value);
    },
    fail(error: unknown) {
      for (const listener of errors) listener(error);
    },
    exit() {
      for (const listener of exits) listener();
    },
    listeners: () => messages.size + errors.size,
  };
}
