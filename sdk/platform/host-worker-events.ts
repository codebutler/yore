import type { OwnedHostWorker } from "./host-worker.ts";

/** The host may end the whole realm while a service request is outstanding.
 * Observe that lifetime as well as protocol/error messages, then detach before
 * initiating our own retirement so abort cannot reenter a settled client. */
export function hostWorkerEvents<Out, In>(
  owned: OwnedHostWorker<Out, In>,
  message: (value: In) => void,
  failed: (error: unknown) => void,
): () => void {
  if (owned.signal.aborted) throw owned.signal.reason;
  const removeMessage = owned.worker.onMessage(message);
  const removeError = owned.worker.onError(failed);
  const aborted = () => {
    failed(owned.signal.reason);
  };
  owned.signal.addEventListener("abort", aborted, { once: true });
  return () => {
    removeMessage();
    removeError();
    owned.signal.removeEventListener("abort", aborted);
  };
}
