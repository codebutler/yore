// Worker-side runtime for the 9P2000.L Linux root server (#2562).
//
// Runs directly next to OPFS ByteTree + MetaStore inside a worker thread,
// transferring 9P2000.L request/reply ArrayBuffers without bouncing through the
// main-thread VFS API. Supports direct worker-to-worker `MessagePort` channels
// attached via `attachPort` (for separate `cache=none` `/` & `/home` and
// `cache=loose` `/nix/store` mounts) and in-worker lazy `/nix/store` NAR
// materialization. Dependency-injected so headless tests run the exact same
// message loop over in-memory tree/meta stores.

import type { WorkerScope } from "../../../platform/worker-scope.ts";
import { HOME_DIR } from "../../../system/files/internal/backends/tree-user-fs.ts";
import type {
  ByteTree,
  EntryRow,
  MetaStore,
} from "../../../system/files/internal/backends/tree-store.ts";
import { LINUX_ROOT_SUBPATH } from "../../../system/files/internal/folder-policy.ts";
import { createLinuxRootFs, type LinuxRootCachePolicy, type LinuxRootFs } from "./linux-root-fs.ts";
import { createNinePRootServer, type NinePRootServer } from "./ninep-root-server.ts";
import {
  createNixStoreMaterializer,
  type NixStoreMaterializer,
  type NixStoreMaterializerConfig,
  type NixStoreMaterializerOptions,
} from "./nix-store-materializer.ts";
import type {
  NinePRootPortAttachConfig,
  NinePRootPortReply,
  NinePRootPortRequest,
  NinePRootWorkerReply,
  NinePRootWorkerRequest,
} from "./ninep-root-protocol.ts";

export interface NinePRootBacking {
  readonly tree: ByteTree;
  readonly meta: MetaStore;
  readonly fetchImpl?: typeof fetch;
  readonly decompress?: NixStoreMaterializerOptions["decompress"];
  readonly verifyEd25519?: NixStoreMaterializerOptions["verifyEd25519"];
  dispose?(): Promise<void>;
}

interface AttachedPortEntry {
  readonly cid: number;
  readonly port: MessagePort;
  readonly config: NinePRootPortAttachConfig;
  close(): Promise<void>;
}

function mergeCacheRule(
  policy: LinuxRootCachePolicy,
  prefix: string,
  mode: "loose" | "none",
): LinuxRootCachePolicy {
  const clean = prefix.replace(/\/+$/, "") || "/";
  if (clean === "/") {
    return { defaultMode: mode, rules: policy.rules ? [...policy.rules] : undefined };
  }
  const existing = (policy.rules ?? []).filter(
    (r) => (r.prefix.replace(/\/+$/, "") || "/") !== clean,
  );
  return {
    defaultMode: policy.defaultMode,
    rules: [...existing, { prefix: clean, mode }],
  };
}

export function serveNinePRootWorker(
  scope: WorkerScope<NinePRootWorkerRequest, NinePRootWorkerReply>,
  openBacking: () => Promise<NinePRootBacking>,
): () => void {
  let backing: NinePRootBacking | null = null;
  let rootFs: LinuxRootFs | null = null;
  let server: NinePRootServer | null = null;
  let nixStore: NixStoreMaterializer | null = null;
  let rootSubPath = LINUX_ROOT_SUBPATH;
  let maxMsize: number | undefined;
  let nixStoreConfig: NixStoreMaterializerConfig | null = null;
  let nextPortCid = 10;
  const attachedPorts = new Map<number, AttachedPortEntry>();
  const frameQueues = new Map<number, Promise<void>>();
  const inFlightFrames = new Set<Promise<void>>();
  let controlQueue: Promise<void> = Promise.resolve();
  /** Aborted as soon as a dispose is asked for. Dispose waits for the frames
   *  that came before it, so their downloads end then, and a frame that comes
   *  after it is refused. */
  const closing = new AbortController();

  function requireReady(): { fs: LinuxRootFs; srv: NinePRootServer } {
    if (!rootFs || !server) {
      throw new Error("9P root worker is not initialized");
    }
    return { fs: rootFs, srv: server };
  }

  /** Taken when a frame arrives, and called when it may begin: it waits for the
   *  control messages that came before the frame, never for a later one. */
  function frameTurn(): () => Promise<void> {
    const before = controlQueue;
    const late = closing.signal.aborted;
    return async () => {
      if (late) throw new Error("9P root worker is closing");
      await before;
    };
  }

  function trackFrame(work: Promise<void>): void {
    inFlightFrames.add(work);
    void work.finally(() => {
      inFlightFrames.delete(work);
    });
  }

  function applyNixStoreConfig(config: NixStoreMaterializerConfig | null): void {
    const { fs, srv } = requireReady();
    nixStoreConfig = config;
    if (!config) {
      nixStore = null;
      srv.setNixStoreMaterializer(null);
      return;
    }
    nixStore = createNixStoreMaterializer({
      fs,
      config,
      fetchImpl: backing?.fetchImpl,
      signal: closing.signal,
      decompress: backing?.decompress,
      verifyEd25519: backing?.verifyEd25519,
    });
    srv.setNixStoreMaterializer(nixStore);
  }

  async function purgeSubtree(
    subPath: string,
    deleteRoot: boolean,
    preserveNames: readonly string[],
    before: readonly Promise<void>[],
  ): Promise<void> {
    if (!backing || !rootFs) throw new Error("9P root worker is not initialized");
    await Promise.allSettled(before);
    const baseSegs = rootSubPath.split("/").filter(Boolean);
    const subSegs = subPath.split("/").filter((s) => s && s !== "." && s !== "..");
    const treePath = `${HOME_DIR}/${[...baseSegs, ...subSegs].join("/")}`;
    const preserve = new Set(preserveNames);

    // 1. Remove physical OPFS entries under `treePath` (skipping preserved top-level dirs).
    const topStat = await backing.tree.stat(treePath).catch(() => null);
    if (topStat) {
      if (deleteRoot || topStat.kind !== "directory") {
        await backing.tree.remove(treePath, { recursive: true }).catch(() => undefined);
      } else {
        const children = await backing.tree.list(treePath).catch(() => []);
        for (const child of children) {
          if (preserve.has(child.name)) continue;
          await backing.tree
            .remove(`${treePath}/${child.name}`, { recursive: true })
            .catch(() => undefined);
        }
      }
    }

    // 2. Remove matching MetaStore entry rows in one durable transaction.
    const allRows = await backing.meta.transact("readonly", (tx) => tx.getAll("entries"));
    const byParent = new Map<string, EntryRow[]>();
    for (const row of allRows) {
      if (!row.parentId) continue;
      let list = byParent.get(row.parentId);
      if (!list) {
        list = [];
        byParent.set(row.parentId, list);
      }
      list.push(row);
    }
    let targetId: string | null = rootFs.rootInodeId;
    for (const seg of subSegs) {
      const kids: EntryRow[] = targetId ? (byParent.get(targetId) ?? []) : [];
      const match: EntryRow | undefined = kids.find((r: EntryRow) => r.name === seg);
      if (!match) {
        targetId = null;
        break;
      }
      targetId = match.id;
    }
    if (targetId) {
      const toDelete: string[] = [];
      const collect = (id: string) => {
        for (const child of byParent.get(id) ?? []) {
          collect(child.id);
          toDelete.push(child.id);
        }
      };
      if (deleteRoot) {
        collect(targetId);
        if (targetId !== rootFs.rootInodeId) toDelete.push(targetId);
      } else {
        for (const child of byParent.get(targetId) ?? []) {
          if (preserve.has(child.name)) continue;
          collect(child.id);
          toDelete.push(child.id);
        }
      }
      if (toDelete.length > 0) {
        await backing.meta.transact(
          "readwrite",
          async (tx) => {
            for (const id of toDelete) await tx.delete("entries", id);
          },
          { durable: true },
        );
      }
    }

    // 3. Reload LinuxRootFs from clean OPFS + MetaStore so in-memory caches match.
    const prevPolicy = rootFs.getCachePolicy();
    await rootFs.dispose();
    rootFs = createLinuxRootFs({
      tree: backing.tree,
      meta: backing.meta,
      rootSubPath,
      cachePolicy: prevPolicy,
    });
    await rootFs.init();
    server = createNinePRootServer({ fs: rootFs, maxMsize });
    for (const entry of attachedPorts.values()) {
      server.registerConnection(entry.cid, {
        mountTag: entry.config.mountTag,
        anamePrefix: entry.config.aname,
        cacheMode: entry.config.cacheMode,
        readOnly: entry.config.readOnly,
        autoCreateAttachDir: entry.config.aname !== "/",
      });
    }
    if (nixStoreConfig) {
      applyNixStoreConfig(nixStoreConfig);
    }
  }

  function bindAttachedPort(
    port: MessagePort,
    config: NinePRootPortAttachConfig,
  ): AttachedPortEntry {
    const { fs, srv } = requireReady();
    const cid = config.cid ?? nextPortCid++;
    const readOnly = config.readOnly ?? false;
    const normalizedAname = config.aname.replace(/\/+$/, "") || "/";

    srv.registerConnection(cid, {
      mountTag: config.mountTag,
      anamePrefix: normalizedAname,
      cacheMode: config.cacheMode,
      readOnly,
      autoCreateAttachDir: normalizedAname !== "/",
    });

    // Keep LinuxRootFs's coherence policy aligned with the attached mount.
    fs.setCachePolicy(mergeCacheRule(fs.getCachePolicy(), normalizedAname, config.cacheMode));

    let closed = false;
    // Serialize frames on this connection in strict FIFO order so pipelined 9P
    // requests (e.g. unkernel's WINDOW=16 Tclunk/Tsetattr/Twalk/Tlcreate bursts
    // during cold seeding) never race on LinuxRootFs dentries or OPFS locks.
    let portQueue: Promise<void> = Promise.resolve();
    const closePort = async (fromQueue = false): Promise<void> => {
      if (closed) return;
      closed = true;
      attachedPorts.delete(cid);
      port.onmessage = null;
      port.onmessageerror = null;
      if (!fromQueue) await portQueue.catch(() => undefined);
      try {
        port.close();
      } catch {
        /* ignore close errors */
      }
      await server?.unregisterConnection(cid).catch(() => undefined);
    };

    const replyOnPort = (msg: NinePRootPortReply, transfer?: Transferable[]): void => {
      if (closed) return;
      try {
        if (transfer && transfer.length > 0) port.postMessage(msg, transfer);
        else port.postMessage(msg);
      } catch {
        /* peer closed */
      }
    };

    port.onmessage = (event: MessageEvent<NinePRootPortRequest>) => {
      const req = event.data;
      const turn = frameTurn();
      const run = async () => {
        try {
          await turn();
          if (closed) return;
          switch (req.op) {
            case "frame": {
              const { srv: activeSrv } = requireReady();
              const replyBytes = await activeSrv.handle(new Uint8Array(req.data), cid);
              const buf = replyBytes.buffer;
              replyOnPort({ id: req.id, op: "frame", ok: true, data: buf }, [buf]);
              return;
            }
            case "info": {
              const { srv: activeSrv } = requireReady();
              replyOnPort({
                id: req.id,
                op: "info",
                ok: true,
                cid,
                msize: activeSrv.msize,
                mountTag: config.mountTag,
                aname: normalizedAname,
                cacheMode: config.cacheMode,
                readOnly,
              });
              return;
            }
            case "invalidate": {
              const { fs: activeFs } = requireReady();
              activeFs.invalidate(req.path);
              nixStore?.invalidate();
              replyOnPort({ id: req.id, op: "invalidate", ok: true });
              return;
            }
            case "close": {
              replyOnPort({ id: req.id, op: "close", ok: true });
              await closePort(true);
              return;
            }
          }
        } catch (error) {
          replyOnPort({
            id: req.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };
      // Writable mounts (e.g. linuxroot) serialize frames in strict FIFO order so
      // pipelined 9P mutations/flushes never race on LinuxRootFs dentries or OPFS
      // exclusive handles. Read-only mounts (e.g. nixstore) run concurrently so
      // parallel first lookups coalesce lazy NAR fetches.
      const work = readOnly ? run() : portQueue.then(run, run);
      if (!readOnly) portQueue = work.catch(() => undefined);
      trackFrame(work);
    };
    port.onmessageerror = () => {
      void closePort();
    };
    port.start();

    const entry: AttachedPortEntry = {
      cid,
      port,
      config: { ...config, aname: normalizedAname, readOnly },
      close: closePort,
    };
    attachedPorts.set(cid, entry);
    return entry;
  }

  /** `before`: the frames that came before it. A later one waits for it. */
  async function processControl(
    req: NinePRootWorkerRequest,
    before: readonly Promise<void>[],
  ): Promise<void> {
    try {
      switch (req.op) {
        case "init": {
          if (!server) {
            rootSubPath = req.rootSubPath ?? LINUX_ROOT_SUBPATH;
            maxMsize = req.maxMsize;
            backing = await openBacking();
            rootFs = createLinuxRootFs({
              tree: backing.tree,
              meta: backing.meta,
              rootSubPath,
              cachePolicy: req.cachePolicy,
            });
            await rootFs.init();
            server = createNinePRootServer({
              fs: rootFs,
              maxMsize,
            });
          } else if (req.cachePolicy) {
            rootFs?.setCachePolicy(req.cachePolicy);
          }
          if (req.nixStore !== undefined) {
            applyNixStoreConfig(req.nixStore);
            if (nixStore) await nixStore.ensureStoreDir();
          }
          const { fs, srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "init",
            msize: srv.msize,
            cachePolicy: fs.getCachePolicy(),
          });
          return;
        }
        case "attachPort": {
          const entry = bindAttachedPort(req.port, req.config);
          const { srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "attachPort",
            cid: entry.cid,
            msize: srv.msize,
            mountTag: entry.config.mountTag,
            aname: entry.config.aname,
            cacheMode: entry.config.cacheMode,
            readOnly: entry.config.readOnly ?? false,
          });
          return;
        }
        case "configureNixStore": {
          applyNixStoreConfig(req.config);
          if (nixStore) await nixStore.ensureStoreDir();
          scope.postMessage({ id: req.id, ok: true, op: "configureNixStore" });
          return;
        }
        case "setCachePolicy": {
          const { fs } = requireReady();
          fs.setCachePolicy(req.cachePolicy);
          scope.postMessage({ id: req.id, ok: true, op: "setCachePolicy" });
          return;
        }
        case "invalidate": {
          const { fs } = requireReady();
          fs.invalidate(req.path);
          nixStore?.invalidate();
          scope.postMessage({ id: req.id, ok: true, op: "invalidate" });
          return;
        }
        case "purge": {
          await purgeSubtree(req.subPath, req.deleteRoot ?? true, req.preserveNames ?? [], before);
          scope.postMessage({ id: req.id, ok: true, op: "purge" });
          return;
        }
        case "stats": {
          const { fs, srv } = requireReady();
          scope.postMessage({
            id: req.id,
            ok: true,
            op: "stats",
            server: srv.stats(),
            fs: fs.metrics(),
            ...(nixStore ? { nixStore: nixStore.metrics() } : {}),
          });
          return;
        }
        case "dispose": {
          await Promise.allSettled(before);
          for (const entry of Array.from(attachedPorts.values())) {
            await entry.close();
          }
          attachedPorts.clear();
          frameQueues.clear();
          const srv = server;
          const b = backing;
          server = null;
          rootFs = null;
          nixStore = null;
          backing = null;
          if (srv) await srv.dispose();
          if (b?.dispose) await b.dispose();
          scope.postMessage({ id: req.id, ok: true, op: "dispose" });
          return;
        }
        case "frame":
          // Handled concurrently outside controlQueue below.
          return;
      }
    } catch (error) {
      scope.postMessage({
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function processFrame(
    req: Extract<NinePRootWorkerRequest, { op: "frame" }>,
    turn: () => Promise<void>,
  ): Promise<void> {
    try {
      await turn();
      const { srv } = requireReady();
      const replyBytes = await srv.handle(new Uint8Array(req.data), req.cid ?? 0);
      const buf = replyBytes.buffer;
      scope.postMessage({ id: req.id, ok: true, op: "frame", data: buf }, [buf]);
    } catch (error) {
      scope.postMessage({
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return scope.onMessage((msg) => {
    if (msg.op === "frame") {
      const cid = msg.cid ?? 0;
      const prev = frameQueues.get(cid) ?? Promise.resolve();
      const turn = frameTurn();
      const work = prev.then(
        () => processFrame(msg, turn),
        () => processFrame(msg, turn),
      );
      frameQueues.set(
        cid,
        work.catch(() => undefined),
      );
      trackFrame(work);
      return;
    }
    if (msg.op === "dispose") closing.abort();
    const before = [...inFlightFrames];
    controlQueue = controlQueue.then(
      () => processControl(msg, before),
      () => processControl(msg, before),
    );
  });
}
