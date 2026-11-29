/** Typed transport used by private worker-backed services. Host adapters own
 * thread creation, structured cloning and termination; clients own protocols. */
export interface HostWorker<Out, In> {
  postMessage(message: Out, transfer?: readonly ArrayBuffer[]): void;
  onMessage(listener: (message: In) => void): () => void;
  onError(listener: (error: unknown) => void): () => void;
  onExit(listener: () => void): () => void;
  /** Resolves only after the thread has exited. Idempotent. */
  terminate(): Promise<void>;
}

export interface OwnedHostWorker<Out, In> {
  readonly worker: HostWorker<Out, In>;
  /** Aborted when disposal starts or the thread exits naturally. */
  readonly signal: AbortSignal;
  dispose(): Promise<void>;
}

export type WorkerFactory<Out, In> = () => HostWorker<Out, In>;

/** Each service owns one protocol-specific binding. Composition roots supply
 * factories; an unbound service never guesses a browser entry point. */
export function workerService<Out, In>(name: string) {
  let factory: WorkerFactory<Out, In> | null = null;
  let closing: Promise<void> | null = null;
  const owned = new Set<OwnedHostWorker<Out, In>>();
  return {
    /** A retiring binding still owns its slot until every thread has exited. */
    canBind(): boolean {
      return factory === null;
    },
    bound(): boolean {
      return factory !== null && closing === null;
    },
    create(): OwnedHostWorker<Out, In> {
      if (!factory || closing) throw new Error(`unavailable: ${name} worker host`);
      const worker = factory();
      const controller = new AbortController();
      let disposed: Promise<void> | null = null;
      let removeExit: () => void = () => {};
      const finish = () => {
        controller.abort(new Error(`${name} worker exited`));
        owned.delete(handle);
        removeExit();
      };
      const handle: OwnedHostWorker<Out, In> = {
        worker,
        signal: controller.signal,
        dispose() {
          if (disposed) return disposed;
          // Assign before aborting: clients may dispose in their abort handler.
          disposed = Promise.resolve()
            .then(() => worker.terminate())
            .then(finish);
          controller.abort(new Error(`${name} worker disposed`));
          return disposed;
        },
      };
      owned.add(handle);
      removeExit = worker.onExit(finish);
      if (controller.signal.aborted) removeExit();
      return handle;
    },
    bind(next: WorkerFactory<Out, In>): () => Promise<void> {
      if (factory) throw new Error(`${name} worker host is already bound`);
      factory = next;
      let release: Promise<void> | null = null;
      return () => {
        if (release) return release;
        closing = Promise.resolve().then(async () => {
          const results = await Promise.allSettled([...owned].map((worker) => worker.dispose()));
          const failures = results.filter((result) => result.status === "rejected");
          if (failures.length)
            throw new AggregateError(
              failures.map((result): unknown => result.reason),
              `${name} worker teardown failed`,
            );
          factory = null;
          closing = null;
        });
        release = closing;
        return release;
      };
    },
  };
}
