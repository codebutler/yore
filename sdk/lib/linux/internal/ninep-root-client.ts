// Thin async client for the worker-side 9P2000.L Linux root server (#2562).
//
// Follows `.claude/rules/workers.md`: spawns the module worker lazily,
// transfers 9P request/reply ArrayBuffers, rejects all in-flight calls on
// worker error, and cleanly terminates on dispose.

import { createModuleWorker, type ModuleWorker } from "../../../platform/make-worker.ts";
import type { LinuxRootCachePolicy, LinuxRootFsMetrics } from "./linux-root-fs.ts";
import type { NinePRootServerStats } from "./ninep-root-server.ts";
import type { NinePRootWorkerReply, NinePRootWorkerRequest } from "./ninep-root-protocol.ts";

const WORKER_URL = new URL("./ninep-root-worker.ts", import.meta.url);

export interface NinePRootClientOptions {
  readonly rootSubPath?: string;
  readonly cachePolicy?: LinuxRootCachePolicy;
  readonly maxMsize?: number;
  /** Optional custom worker factory (for tests). */
  readonly createWorker?: () => ModuleWorker;
}

export interface NinePRootClient {
  init(): Promise<{ msize: number; cachePolicy: LinuxRootCachePolicy }>;
  handle(reqBytes: Uint8Array, cid?: number): Promise<Uint8Array<ArrayBuffer>>;
  setCachePolicy(cachePolicy: LinuxRootCachePolicy): Promise<void>;
  invalidate(path?: string): Promise<void>;
  stats(): Promise<{ server: NinePRootServerStats; fs: LinuxRootFsMetrics }>;
  dispose(): Promise<void>;
}

type Pending = {
  resolve: (reply: NinePRootWorkerReply) => void;
  reject: (error: Error) => void;
};

type RequestBody = NinePRootWorkerRequest extends infer R
  ? R extends NinePRootWorkerRequest
    ? Omit<R, "id">
    : never
  : never;

export function createNinePRootClient(options: NinePRootClientOptions = {}): NinePRootClient {
  let worker: ModuleWorker | null = null;
  let nextId = 1;
  let disposed = false;
  const pending = new Map<number, Pending>();

  function failAll(error: Error): void {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }

  function ensureWorker(): ModuleWorker {
    if (disposed) throw new Error("9P root client is disposed");
    if (worker) return worker;
    const spawned = options.createWorker ? options.createWorker() : createModuleWorker(WORKER_URL);
    spawned.onmessage = (event: MessageEvent<NinePRootWorkerReply>) => {
      const waiter = pending.get(event.data.id);
      if (!waiter) return;
      pending.delete(event.data.id);
      waiter.resolve(event.data);
    };
    spawned.onerror = (event) => {
      const err = new Error(event.message || "9P root worker failed");
      failAll(err);
      void Promise.resolve(spawned.terminate()).catch(() => undefined);
      if (worker === spawned) worker = null;
    };
    worker = spawned;
    return spawned;
  }

  function call(request: RequestBody, transfer?: ArrayBuffer[]): Promise<NinePRootWorkerReply> {
    return new Promise((resolve, reject) => {
      let target: ModuleWorker;
      try {
        target = ensureWorker();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const msg = { ...request, id } as NinePRootWorkerRequest;
      if (transfer && transfer.length > 0) target.postMessage(msg, transfer);
      else target.postMessage(msg);
    });
  }

  return {
    async init() {
      const reply = await call({
        op: "init",
        rootSubPath: options.rootSubPath,
        cachePolicy: options.cachePolicy,
        maxMsize: options.maxMsize,
      });
      if (!reply.ok) throw new Error(reply.error);
      if (reply.op !== "init") throw new Error(`Unexpected 9P root worker reply: ${reply.op}`);
      return { msize: reply.msize, cachePolicy: reply.cachePolicy };
    },

    async handle(reqBytes, cid = 0) {
      // Copy into an unshared ArrayBuffer for safe transfer (reqBytes may view a SAB).
      const copy = new Uint8Array(reqBytes.byteLength);
      copy.set(reqBytes);
      const reply = await call({ op: "frame", cid, data: copy.buffer }, [copy.buffer]);
      if (!reply.ok) throw new Error(reply.error);
      if (reply.op !== "frame") throw new Error(`Unexpected 9P root worker reply: ${reply.op}`);
      return new Uint8Array(reply.data);
    },

    async setCachePolicy(cachePolicy) {
      const reply = await call({ op: "setCachePolicy", cachePolicy });
      if (!reply.ok) throw new Error(reply.error);
    },

    async invalidate(path) {
      const reply = await call({ op: "invalidate", path });
      if (!reply.ok) throw new Error(reply.error);
    },

    async stats() {
      const reply = await call({ op: "stats" });
      if (!reply.ok) throw new Error(reply.error);
      if (reply.op !== "stats") throw new Error(`Unexpected 9P root worker reply: ${reply.op}`);
      return { server: reply.server, fs: reply.fs };
    },

    async dispose() {
      if (disposed) return;
      const active = worker;
      if (active) {
        try {
          await call({ op: "dispose" });
        } catch {
          /* ignore errors on teardown */
        }
      }
      disposed = true;
      worker = null;
      failAll(new Error("9P root client disposed"));
      if (active) await active.terminate();
    },
  };
}
