// Thin async client for the worker-side 9P2000.L Linux root server (#2562).
//
// Follows `.claude/rules/workers.md`: spawns the module worker lazily,
// transfers 9P request/reply ArrayBuffers and dedicated worker-to-worker
// MessagePorts, rejects all in-flight calls on worker error, and cleanly
// terminates on dispose.

import { createModuleWorker, type ModuleWorker } from "../../../platform/make-worker.ts";
import type { LinuxRootCachePolicy, LinuxRootFsMetrics } from "./linux-root-fs.ts";
import type { NinePRootServerStats } from "./ninep-root-server.ts";
import type {
  NinePPortCacheMode,
  NinePRootPortAttachConfig,
  NinePRootWorkerReply,
  NinePRootWorkerRequest,
} from "./ninep-root-protocol.ts";
import type {
  NixStoreMaterializerConfig,
  NixStoreMaterializerMetrics,
} from "./nix-store-materializer.ts";

const WORKER_URL = new URL("./ninep-root-worker.ts", import.meta.url);

export interface NinePRootClientOptions {
  readonly rootSubPath?: string;
  readonly cachePolicy?: LinuxRootCachePolicy;
  readonly maxMsize?: number;
  readonly nixStore?: NixStoreMaterializerConfig;
  /** Optional custom worker factory (for tests). */
  readonly createWorker?: () => ModuleWorker;
}

export interface AttachedNinePPortInfo {
  readonly cid: number;
  readonly msize: number;
  readonly mountTag: string;
  readonly aname: string;
  readonly cacheMode: NinePPortCacheMode;
  readonly readOnly: boolean;
}

export interface ConnectedNinePChannel extends AttachedNinePPortInfo {
  /** Peer port ready to transfer directly into a Linux kernel worker. */
  readonly port: MessagePort;
}

export interface NinePRootClient {
  init(): Promise<{ msize: number; cachePolicy: LinuxRootCachePolicy }>;
  handle(reqBytes: Uint8Array, cid?: number): Promise<Uint8Array<ArrayBuffer>>;
  /** Transfer `port` directly into `ninep-root-worker.ts` for zero-main-thread-hop 9P I/O. */
  attachPort(port: MessagePort, config: NinePRootPortAttachConfig): Promise<AttachedNinePPortInfo>;
  /** Allocate a `MessageChannel`, transfer one end into `ninep-root-worker.ts`, and return the peer port. */
  connectChannel(config: NinePRootPortAttachConfig): Promise<ConnectedNinePChannel>;
  configureNixStore(config: NixStoreMaterializerConfig | null): Promise<void>;
  setCachePolicy(cachePolicy: LinuxRootCachePolicy): Promise<void>;
  invalidate(path?: string): Promise<void>;
  purge(options: {
    readonly subPath: string;
    readonly deleteRoot?: boolean;
    readonly preserveNames?: readonly string[];
  }): Promise<void>;
  stats(): Promise<{
    server: NinePRootServerStats;
    fs: LinuxRootFsMetrics;
    nixStore?: NixStoreMaterializerMetrics;
  }>;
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

  function call(request: RequestBody, transfer?: Transferable[]): Promise<NinePRootWorkerReply> {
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

  async function attachPort(
    port: MessagePort,
    config: NinePRootPortAttachConfig,
  ): Promise<AttachedNinePPortInfo> {
    const reply = await call({ op: "attachPort", port, config }, [port]);
    if (!reply.ok) throw new Error(reply.error);
    if (reply.op !== "attachPort") {
      throw new Error(`Unexpected 9P root worker reply: ${reply.op}`);
    }
    return {
      cid: reply.cid,
      msize: reply.msize,
      mountTag: reply.mountTag,
      aname: reply.aname,
      cacheMode: reply.cacheMode,
      readOnly: reply.readOnly,
    };
  }

  return {
    async init() {
      const reply = await call({
        op: "init",
        rootSubPath: options.rootSubPath,
        cachePolicy: options.cachePolicy,
        maxMsize: options.maxMsize,
        nixStore: options.nixStore,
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

    attachPort,

    async connectChannel(config) {
      const channel = new MessageChannel();
      try {
        const info = await attachPort(channel.port2, config);
        return { ...info, port: channel.port1 };
      } catch (error) {
        channel.port1.close();
        channel.port2.close();
        throw error;
      }
    },

    async configureNixStore(config) {
      const reply = await call({ op: "configureNixStore", config });
      if (!reply.ok) throw new Error(reply.error);
    },

    async setCachePolicy(cachePolicy) {
      const reply = await call({ op: "setCachePolicy", cachePolicy });
      if (!reply.ok) throw new Error(reply.error);
    },

    async invalidate(path) {
      const reply = await call({ op: "invalidate", path });
      if (!reply.ok) throw new Error(reply.error);
    },

    async purge(purgeOptions) {
      const reply = await call({
        op: "purge",
        subPath: purgeOptions.subPath,
        deleteRoot: purgeOptions.deleteRoot,
        preserveNames: purgeOptions.preserveNames,
      });
      if (!reply.ok) throw new Error(reply.error);
    },

    async stats() {
      const reply = await call({ op: "stats" });
      if (!reply.ok) throw new Error(reply.error);
      if (reply.op !== "stats") throw new Error(`Unexpected 9P root worker reply: ${reply.op}`);
      return {
        server: reply.server,
        fs: reply.fs,
        ...(reply.nixStore ? { nixStore: reply.nixStore } : {}),
      };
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
