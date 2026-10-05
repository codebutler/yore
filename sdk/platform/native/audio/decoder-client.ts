export interface AudioFormat {
  sampleRate: number;
  channels: number;
  duration: number;
}
/** The worker closes its native owners before acknowledging disposal and terminating. */
export function createAudioDecoder(bytes: ArrayBuffer) {
  const worker = new Worker(new URL("./decoder-worker.ts", import.meta.url), { type: "module" });
  let sequence = 0;
  let closed = false;
  let failure: { error: unknown } | null = null;
  let disposal: Promise<void> | null = null;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.error) request.reject(data.error);
    else request.resolve(data.result);
  };
  const fail = (error: unknown) => {
    failure = { error };
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  worker.onerror = (event) => fail(new Error(event.message || "Audio decoder worker failed"));
  worker.onmessageerror = () => fail(new Error("Invalid audio decoder message"));
  function request<T>(operation: string, payload = {}, transfer: Transferable[] = []): Promise<T> {
    if (failure) return Promise.reject(failure.error);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
      try {
        worker.postMessage({ id, operation, ...payload }, transfer);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }
  const ready = request<AudioFormat>("open", { bytes }, [bytes]);
  // An owner may retire while opening, before it has awaited metadata.
  void ready.catch(() => {});
  return {
    ready,
    read(frames: number) {
      if (closed) return Promise.reject(new Error("Audio decoder closed"));
      return request<Float32Array<ArrayBuffer>[]>("read", { frames });
    },
    seek(seconds: number) {
      if (closed) return Promise.reject(new Error("Audio decoder closed"));
      return request<void>("seek", { seconds });
    },
    dispose() {
      if (disposal) return disposal;
      closed = true;
      disposal = (async () => {
        const errors: unknown[] = [];
        try {
          await request<void>("close");
        } catch (error) {
          errors.push(error);
        }
        try {
          await worker.terminate();
        } catch (error) {
          errors.push(error);
        }
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        if (errors.length) throw new AggregateError(errors, "Decoder shutdown failed");
      })();
      return disposal;
    },
  };
}
