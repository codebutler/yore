import type { ModuleWorker } from "../../make-worker.ts";
import type {
  AudioGraphOperation,
  AudioGraphRequest,
  AudioGraphResponse,
} from "./graph-protocol.ts";
import type { AudioTask, AudioTaskFactory } from "../../audio-task.ts";
import type { createAudioOutput } from "./output.ts";
export function nativeAudioTasks(host: ReturnType<typeof createAudioOutput>, repository: string) {
  const owners = new Set<AudioTask>();
  let closed = false;
  const create: AudioTaskFactory = (module, options) => {
    if (closed) throw new Error("Audio task host closed");
    const unsubscribe = host.subscribe(() => {
      pump();
    });
    let pump = () => {};
    let worker: ModuleWorker;
    try {
      worker = new Worker(new URL("./graph-worker.ts", import.meta.url), { type: "module" });
    } catch (error) {
      unsubscribe();
      throw error;
    }
    const pending = new Map<
      number,
      { resolve(value: unknown): void; reject(error: unknown): void }
    >();
    let sequence = 0,
      revision = 0,
      running = false,
      rendering = false,
      disposed = false;
    let player: ReturnType<typeof host.createPlayer> | null = null;
    // Why it can never play: its graph did not open, or its worker is gone. An
    // output that cannot be had is no such failure: there may be one next time.
    let failure: { error: unknown } | null = null;
    let disposal: Promise<void> | null = null;
    let crashed = false;
    const isDisposed = () => disposed;
    function request<T>(message: AudioGraphOperation): Promise<T> {
      const { operation } = message;
      // Forward the exact task failure to all pending callers, including foreign thrown values.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      if (failure && (operation !== "close" || crashed)) return Promise.reject(failure.error);
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, {
          resolve: (value) => {
            resolve(value as T);
          },
          reject,
        });
        try {
          worker.postMessage({ id, ...message } satisfies AudioGraphRequest);
        } catch (error) {
          pending.delete(id);
          // postMessage failures retain their original identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      });
    }
    worker.onmessage = ({ data }: MessageEvent<AudioGraphResponse>) => {
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) request.reject(data.error);
      else request.resolve(data.result);
    };
    function stop() {
      revision++;
      running = false;
      const current = player;
      player = null;
      current?.close();
    }
    function fail(error: unknown) {
      if (crashed) {
        failure = { error };
        for (const request of pending.values()) request.reject(error);
        pending.clear();
      }
      try {
        stop();
      } catch (cleanup) {
        error = new AggregateError([error, cleanup], "Audio task failure");
      }
      if (!disposed) peer.onError?.(error);
    }
    worker.onerror = (event) => {
      crashed = true;
      fail(new Error(event.message || "Audio graph worker failed"));
    };
    worker.onmessageerror = () => {
      crashed = true;
      fail(new Error("Invalid audio graph worker message"));
    };
    const ready = request<undefined>({ operation: "open", module, options, repository });
    void ready.catch((error: unknown) => {
      failure = { error };
      fail(error);
    });
    pump = () => {
      if (disposed || !running || rendering || !player) return;
      try {
        if (player.queuedFrames() >= 4800) return;
        rendering = true;
        const generation = revision,
          target = player;
        void request<{ channels: Float32Array<ArrayBuffer>[]; snapshot: unknown }>({
          operation: "render",
        })
          .then((result) => {
            if (disposed || generation !== revision || player !== target) return;
            target.play(48000, result.channels);
            peer.onSnapshot?.(result.snapshot);
          })
          .catch(fail)
          .finally(() => {
            rendering = false;
            // The next block follows at once while the queue is short: a
            // host whose pump is late (a busy UI thread, a paced loop) must
            // not starve the device a block at a time.
            pump();
          });
      } catch (error) {
        fail(error);
      }
    };
    const peer: AudioTask = {
      onSnapshot: null,
      onError: null,
      get queuedSeconds() {
        return (player?.queuedFrames() ?? 0) / 48000;
      },
      async call<T>(method: string, args: unknown[] = []): Promise<T> {
        if (isDisposed()) throw new Error("Audio task disposed");
        await ready;
        if (isDisposed()) throw new Error("Audio task disposed");
        return request<T>({ operation: "call", method, args });
      },
      cancelPending() {
        if (!disposed) worker.postMessage({ operation: "cancel" } satisfies AudioGraphRequest);
      },
      setRunning(value) {
        if (isDisposed()) throw new Error("Audio task disposed");
        if (value === running) return;
        if (!value) {
          stop();
          return;
        }
        if (failure) throw failure.error;
        player = host.createPlayer();
        running = true;
      },
      dispose() {
        if (disposal) return disposal;
        disposed = true;
        const errors: unknown[] = [];
        try {
          stop();
        } catch (error) {
          errors.push(error);
        }
        unsubscribe();
        disposal = (async () => {
          try {
            await request({ operation: "close" });
          } catch (error) {
            errors.push(error);
          }
          try {
            await worker.terminate();
          } catch (error) {
            errors.push(error);
          }
          owners.delete(peer);
          worker.onmessage = worker.onerror = worker.onmessageerror = null;
          if (errors.length) throw new AggregateError(errors, "Audio task disposal failed");
        })();
        return disposal;
      },
    };
    owners.add(peer);
    return peer;
  };
  return {
    create,
    get resources() {
      return owners.size;
    },
    async dispose() {
      closed = true;
      const results = await Promise.allSettled([...owners].map((owner) => owner.dispose()));
      const errors = results
        .filter((result) => result.status === "rejected")
        .map((result): unknown => result.reason);
      if (errors.length) throw new AggregateError(errors, "Audio task host shutdown failed");
    },
  };
}
