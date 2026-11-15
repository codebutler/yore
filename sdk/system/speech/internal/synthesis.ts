/** One lazy synthesis worker per voice. Cancellation retires the exact worker. */
export interface SpeechSamples {
  pcm: Float32Array<ArrayBuffer>;
  sampleRate: number;
  lowpass?: number;
  energy: Float32Array<ArrayBuffer>;
}
export type SpeechReply =
  | { readonly id: number; readonly error: Error; readonly result?: never }
  | { readonly id: number; readonly result: SpeechSamples | null; readonly error?: never };

export function createSynthesis() {
  let worker: Worker | null = null;
  let engine = "";
  let sequence = 0;
  let disposed = false;
  let pending: {
    id: number;
    resolve(value: SpeechSamples | null): void;
    reject(error: unknown): void;
  } | null = null;
  const retiring = new Set<Promise<void>>();
  const failures: unknown[] = [];
  function retire() {
    const current = worker;
    worker = null;
    if (!current) return;
    current.onmessage = current.onerror = current.onmessageerror = null;
    const task = Promise.resolve()
      .then(() => {
        current.terminate();
      })
      .then(
        () => {},
        (error: unknown) => {
          failures.push(error);
        },
      );
    retiring.add(task);
    void task.then(() => retiring.delete(task));
  }
  function cancel() {
    const request = pending;
    pending = null;
    if (request) {
      retire();
      request.resolve(null);
    }
  }
  return {
    cancel,
    render(id: string, text: string): Promise<SpeechSamples | null> {
      if (disposed) return Promise.reject(new Error("Speech synthesis disposed"));
      cancel();
      if (engine !== id) retire();
      engine = id;
      return new Promise((resolve, reject) => {
        const request = { id: ++sequence, resolve, reject };
        pending = request;
        try {
          if (!worker) {
            const current = new Worker(new URL("./synthesis-worker.ts", import.meta.url), {
              type: "module",
            });
            worker = current;
            const fail = (error: unknown) => {
              if (worker !== current) return;
              const request = pending;
              pending = null;
              retire();
              request?.reject(error);
            };
            current.onerror = (event) => {
              fail(new Error(event.message || "Speech worker failed"));
            };
            current.onmessageerror = () => {
              fail(new Error("Invalid speech worker message"));
            };
            current.onmessage = (event: MessageEvent<SpeechReply>) => {
              const request = pending;
              if (worker !== current || !request || event.data.id !== request.id) return;
              pending = null;
              if (event.data.error) {
                retire();
                request.reject(event.data.error);
              } else request.resolve(event.data.result);
            };
          }
          worker.postMessage({ id: request.id, engine, text });
        } catch (error) {
          pending = null;
          retire();
          // Propagate the original acquired failure; wrapping would change error identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      });
    },
    async dispose() {
      disposed = true;
      cancel();
      retire();
      await Promise.all(retiring);
      if (failures.length) throw new AggregateError(failures, "Speech worker disposal failed");
    },
  };
}
