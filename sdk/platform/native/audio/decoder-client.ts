import type { AudioFormat, AudioDecoderReply, AudioDecoderRequest } from "./decoder-protocol.ts";
export type { AudioFormat } from "./decoder-protocol.ts";
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
type RequestPayload = WithoutId<AudioDecoderRequest>;
/** Decodes a sound file's bytes, or the file at a path. The worker closes its
 *  native owners before acknowledging disposal and terminating. */
export function createAudioDecoder(source: ArrayBuffer | string) {
  const worker = new Worker(new URL("./decoder-worker.ts", import.meta.url), { type: "module" });
  let sequence = 0;
  let closed = false;
  let failure: { error: unknown } | null = null;
  let disposal: Promise<void> | null = null;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  worker.onmessage = ({ data }: MessageEvent<AudioDecoderReply>) => {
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
  worker.onerror = (event) => {
    fail(new Error(event.message || "Audio decoder worker failed"));
  };
  worker.onmessageerror = () => {
    fail(new Error("Invalid audio decoder message"));
  };
  function request<T>(message: RequestPayload, transfer: Transferable[] = []): Promise<T> {
    // Preserve the original worker failure (including host-provided error identities).
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (failure) return Promise.reject(failure.error);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, {
        resolve: (value) => {
          resolve(value as T);
        },
        reject,
      });
      try {
        worker.postMessage({ id, ...message } satisfies AudioDecoderRequest, transfer);
      } catch (error) {
        pending.delete(id);
        // Preserve the synchronous postMessage failure exactly.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      }
    });
  }
  const ready =
    typeof source === "string"
      ? request<AudioFormat>({ operation: "open", file: source })
      : request<AudioFormat>({ operation: "open", bytes: source }, [source]);
  // An owner may retire while opening, before it has awaited metadata.
  void ready.catch(() => {});
  return {
    ready,
    read(frames: number) {
      if (closed) return Promise.reject(new Error("Audio decoder closed"));
      return request<Float32Array<ArrayBuffer>[]>({ operation: "read", frames });
    },
    seek(seconds: number) {
      if (closed) return Promise.reject(new Error("Audio decoder closed"));
      return request<undefined>({ operation: "seek", seconds });
    },
    dispose() {
      if (disposal) return disposal;
      closed = true;
      disposal = (async () => {
        const errors: unknown[] = [];
        try {
          await request<undefined>({ operation: "close" });
        } catch (error) {
          errors.push(error);
        }
        try {
          worker.terminate();
          // Retain the original await turn after the close acknowledgement.
          await Promise.resolve();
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
