// Page-side client for the SMB protocol Worker (worker.ts), plus a direct
// in-process engine implementing the exact same interface for headless tests
// and fallback when module Workers are unavailable.

import { NTSTATUS } from "./types.ts";
import { SmbStatusError } from "./shares.ts";
import type { SmbServerBackend } from "./smb2.ts";
import {
  buildAllBrowserAnnouncements,
  handleBrowserDatagram,
  handleNbnsDatagram,
  SmbConnectionMux,
  UntakenAnswers,
  type BrowserAnnouncementEvent,
  type SmbServerIdentity,
} from "./server-dispatch.ts";
import type {
  PageToWorkerMsg,
  SmbWorkerConfig,
  VfsRpcCall,
  WorkerToPageMsg,
} from "./worker-protocol.ts";

/** What the engine has to say of one connection. */
export interface SmbConnHandlers {
  /** Sends an answer, and hears when it has gone out: while too much has not, no
   *  question is looked at. */
  readonly send: (bytes: Uint8Array, taken: () => void) => void;
  /** So much waits to be answered that no more should be read, or it may be
   *  read again. */
  readonly onFull: (isFull: boolean) => void;
  readonly onFatal: () => void;
}

export interface SmbEngineClient {
  configure(config: SmbWorkerConfig): void;
  openConn(connId: string, directTcp: boolean, handlers: SmbConnHandlers): void;
  pushConnData(connId: string, data: Uint8Array): void;
  closeConn(connId: string, abortWrites: boolean): void;
  /** The connections that have a question under way. */
  answering(): Promise<ReadonlySet<string>>;
  handleNbns(data: Uint8Array): Promise<Uint8Array | null>;
  handleBrowser(data: Uint8Array): Promise<{
    readonly replies: readonly {
      readonly host: string;
      readonly port: number;
      readonly data: Uint8Array;
    }[];
    readonly announcement: BrowserAnnouncementEvent | null;
  }>;
  buildAnnouncements(): Promise<readonly Uint8Array[]>;
  shutdown(): Promise<void>;
}

async function dispatchVfsCall(backend: SmbServerBackend, call: VfsRpcCall): Promise<unknown> {
  switch (call.op) {
    case "listShares":
      return await backend.listShares(call.serverName);
    case "findShare":
      return await backend.findShare(call.serverName, call.shareName);
    case "open":
      return await backend.open(call.params);
    case "read":
      return await backend.read(call.handleId, call.offset, call.length);
    case "write":
      return await backend.write(call.handleId, call.offset, call.data);
    case "setEndOfFile":
      await backend.setEndOfFile(call.handleId, call.newSize);
      return undefined;
    case "setMtime":
      await backend.setMtime(call.handleId, call.mtimeMs);
      return undefined;
    case "setDeleteOnClose":
      await backend.setDeleteOnClose(call.handleId, call.flag);
      return undefined;
    case "rename":
      await backend.rename(call.handleId, call.newRelativePath, call.replaceIfExists);
      return undefined;
    case "statHandle":
      return await backend.statHandle(call.handleId);
    case "queryDirectory":
      return await backend.queryDirectory(call.handleId, call.pattern, call.opts);
    case "fsSpace":
      return await backend.fsSpace(call.serverName, call.shareName);
    case "flush":
      await backend.flush(call.handleId);
      return undefined;
    case "closeHandle":
      return await backend.closeHandle(call.handleId, call.abort);
    case "closeSession":
      await backend.closeSession(call.ownerSession, call.abortWrites);
      return undefined;
  }
}

/**
 * In-process SMB engine implementing `SmbEngineClient` without spawning a Worker.
 * Used by headless tests and as a fallback if Worker startup fails.
 */
export function createDirectSmbEngine(backend: SmbServerBackend): SmbEngineClient {
  let cfg: SmbWorkerConfig = {
    serverName: backend.serverName,
    workgroup: backend.workgroup,
    ip: "10.0.2.1",
    comment: backend.comment,
    serverGuid: backend.serverGuid,
    virtualServers: [],
    browserServers: [],
  };
  const conns = new Map<string, { mux: SmbConnectionMux; untaken: UntakenAnswers }>();

  const identity = (): SmbServerIdentity => ({
    serverName: cfg.serverName,
    workgroup: cfg.workgroup,
    ip: cfg.ip,
    comment: cfg.comment,
    virtualNames: () => cfg.virtualServers,
  });

  return {
    configure(next) {
      cfg = next;
    },
    openConn(connId, directTcp, handlers) {
      const untaken = new UntakenAnswers();
      const mux = new SmbConnectionMux({
        directTcp,
        backend,
        connId,
        serversForBrowser: () => cfg.browserServers,
        send(bytes) {
          untaken.sent(bytes.length);
          handlers.send(bytes, () => {
            untaken.taken(bytes.length);
          });
        },
        sent: () => untaken.room(),
        onFull: handlers.onFull,
        onFatal: handlers.onFatal,
      });
      conns.set(connId, { mux, untaken });
    },
    pushConnData(connId, data) {
      conns.get(connId)?.mux.pushBytes(data);
    },
    closeConn(connId, abortWrites) {
      const conn = conns.get(connId);
      if (conn) {
        conns.delete(connId);
        conn.untaken.end();
        void conn.mux.close(abortWrites);
      }
    },
    answering() {
      const ids = [...conns].flatMap(([id, { mux }]) => (mux.isAnswering ? [id] : []));
      return Promise.resolve(new Set(ids));
    },
    handleNbns(data) {
      return Promise.resolve(handleNbnsDatagram(data, identity()));
    },
    handleBrowser(data) {
      let announcement: BrowserAnnouncementEvent | null = null;
      const { replyTo } = handleBrowserDatagram(data, identity(), (ev) => {
        announcement = ev;
      });
      return Promise.resolve({ replies: replyTo, announcement });
    },
    buildAnnouncements() {
      return Promise.resolve(buildAllBrowserAnnouncements(identity()));
    },
    async shutdown() {
      const all = [...conns.values()];
      conns.clear();
      for (const { mux, untaken } of all) {
        untaken.end();
        await mux.close(true).catch(() => {});
      }
    },
  };
}

/**
 * Spawn the dedicated SMB module Worker (`.claude/rules/workers.md`) and wire
 * bidirectional VFS RPC + connection byte forwarding.
 */
export async function spawnSmbWorkerEngine(
  backend: SmbServerBackend,
  onWorkerCrash?: (reason: string) => void,
): Promise<SmbEngineClient> {
  if (typeof Worker !== "function") {
    return createDirectSmbEngine(backend);
  }

  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const connHandlers = new Map<string, SmbConnHandlers>();
  let nextReqId = 1;
  const nbnsPending = new Map<number, (reply: Uint8Array | null) => void>();
  const browsePending = new Map<
    number,
    (res: {
      readonly replies: readonly {
        readonly host: string;
        readonly port: number;
        readonly data: Uint8Array;
      }[];
      readonly announcement: BrowserAnnouncementEvent | null;
    }) => void
  >();
  const answeringPending = new Map<number, (connIds: ReadonlySet<string>) => void>();
  const annPending = new Map<number, (datagrams: readonly Uint8Array[]) => void>();
  let shutdownResolve: (() => void) | null = null;
  let readyResolve: (() => void) | null = null;
  let readyReject: ((err: unknown) => void) | null = null;

  const readyPromise = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const post = (msg: PageToWorkerMsg) => {
    worker.postMessage(msg);
  };

  worker.addEventListener("error", (ev) => {
    const msg = ev.message || "SMB worker error";
    readyReject?.(new Error(msg));
    readyReject = null;
    onWorkerCrash?.(msg);
  });

  worker.addEventListener("message", (ev: MessageEvent<WorkerToPageMsg>) => {
    const msg = ev.data;
    switch (msg.type) {
      case "ready":
        readyResolve?.();
        readyResolve = null;
        readyReject = null;
        break;
      case "conn-send":
        connHandlers.get(msg.connId)?.send(msg.data, () => {
          post({ type: "conn-taken", connId: msg.connId, bytes: msg.data.length });
        });
        break;
      case "conn-full":
        connHandlers.get(msg.connId)?.onFull(msg.isFull);
        break;
      case "conn-fatal":
        connHandlers.get(msg.connId)?.onFatal();
        break;
      case "answering-reply":
        answeringPending.get(msg.reqId)?.(new Set(msg.connIds));
        answeringPending.delete(msg.reqId);
        break;
      case "udp-137-reply": {
        const fn = nbnsPending.get(msg.reqId);
        if (fn) {
          nbnsPending.delete(msg.reqId);
          fn(msg.data);
        }
        break;
      }
      case "udp-138-reply": {
        const fn = browsePending.get(msg.reqId);
        if (fn) {
          browsePending.delete(msg.reqId);
          fn({ replies: msg.replies, announcement: msg.announcement });
        }
        break;
      }
      case "announcements": {
        const fn = annPending.get(msg.reqId);
        if (fn) {
          annPending.delete(msg.reqId);
          fn(msg.datagrams);
        }
        break;
      }
      case "vfs-call": {
        void (async () => {
          try {
            const result = await dispatchVfsCall(backend, msg.call);
            post({ type: "vfs-reply", rpcId: msg.rpcId, ok: true, result });
          } catch (err) {
            const status = err instanceof SmbStatusError ? err.status : NTSTATUS.UNSUCCESSFUL;
            const message = err instanceof Error ? err.message : String(err);
            post({ type: "vfs-reply", rpcId: msg.rpcId, ok: false, status, message });
          }
        })();
        break;
      }
      case "shutdown-done":
        shutdownResolve?.();
        shutdownResolve = null;
        break;
    }
  });

  // Wait up to 5 seconds for module worker readiness.
  await Promise.race([
    readyPromise,
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error("SMB worker startup timed out"));
      }, 5000);
    }),
  ]);

  return {
    configure(config) {
      post({ type: "configure", config });
    },
    openConn(connId, directTcp, handlers) {
      connHandlers.set(connId, handlers);
      post({ type: "conn-open", connId, directTcp });
    },
    pushConnData(connId, data) {
      post({ type: "conn-data", connId, data });
    },
    closeConn(connId, abortWrites) {
      connHandlers.delete(connId);
      post({ type: "conn-close", connId, abortWrites });
    },
    answering() {
      const reqId = nextReqId++;
      return new Promise((resolve) => {
        answeringPending.set(reqId, resolve);
        post({ type: "answering", reqId });
      });
    },
    handleNbns(data) {
      const reqId = nextReqId++;
      return new Promise((resolve) => {
        nbnsPending.set(reqId, resolve);
        post({ type: "udp-137", reqId, data });
      });
    },
    handleBrowser(data) {
      const reqId = nextReqId++;
      return new Promise((resolve) => {
        browsePending.set(reqId, resolve);
        post({ type: "udp-138", reqId, data });
      });
    },
    buildAnnouncements() {
      const reqId = nextReqId++;
      return new Promise((resolve) => {
        annPending.set(reqId, resolve);
        post({ type: "build-announcements", reqId });
      });
    },
    async shutdown() {
      const reqId = nextReqId++;
      await Promise.race([
        new Promise<void>((resolve) => {
          shutdownResolve = resolve;
          post({ type: "shutdown", reqId });
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
      connHandlers.clear();
      worker.terminate();
    },
  };
}
