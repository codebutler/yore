/** Module-worker creation supplied by the desktop host. Workers remain private
 * to the async service clients; applications use those services, not this seam. */
export interface WorkerHost {
  createModuleWorker(url: URL): Worker;
}

let current: WorkerHost | null = null;

export function workerHost(): WorkerHost {
  if (!current) throw new Error("Desktop workers are not bound");
  return current;
}

export function bindWorkerHost(host: WorkerHost): () => void {
  if (current) throw new Error("Desktop workers are already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
