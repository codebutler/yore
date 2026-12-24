// Dedicated module Worker running the SMB1/2/3, SPNEGO/NTLMSSP, DCE/RPC, RAP,
// NBNS, and CIFS Browser protocol engines off the main thread.
//
// Loaded via `new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })`.
// Keeps zero DOM/VFS state: every filesystem operation is proxied back to the
// page-side ShareHost via `vfs-call` / `vfs-reply`.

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
  VfsRpcResultMap,
  WorkerToPageMsg,
} from "./worker-protocol.ts";

interface WorkerScopeLike {
  postMessage(msg: WorkerToPageMsg, transfer?: Transferable[]): void;
  addEventListener(type: "message", fn: (ev: { data: PageToWorkerMsg }) => void): void;
}

const scope = globalThis as unknown as WorkerScopeLike;

let config: SmbWorkerConfig = {
  serverName: "YORE",
  workgroup: "WORKGROUP",
  ip: "10.0.2.1",
  comment: "Yore Desktop",
  serverGuid: new Uint8Array(16),
  virtualServers: [],
  browserServers: [],
};

let nextRpcId = 1;
const pendingRpc = new Map<
  number,
  { resolve: (val: unknown) => void; reject: (err: unknown) => void }
>();
const conns = new Map<string, { mux: SmbConnectionMux; untaken: UntakenAnswers }>();

function callVfs<K extends VfsRpcCall["op"]>(
  call: Extract<VfsRpcCall, { op: K }>,
): Promise<VfsRpcResultMap[K]> {
  const rpcId = nextRpcId++;
  return new Promise((resolve, reject) => {
    pendingRpc.set(rpcId, {
      resolve: (v) => {
        resolve(v as VfsRpcResultMap[K]);
      },
      reject,
    });
    scope.postMessage({ type: "vfs-call", rpcId, call });
  });
}

const backend: SmbServerBackend = {
  get serverName() {
    return config.serverName;
  },
  get workgroup() {
    return config.workgroup;
  },
  get serverGuid() {
    return config.serverGuid;
  },
  get comment() {
    return config.comment;
  },
  listShares: (serverName) => callVfs({ op: "listShares", serverName }),
  findShare: (serverName, shareName) => callVfs({ op: "findShare", serverName, shareName }),
  open: (params) => callVfs({ op: "open", params }),
  read: (handleId, offset, length) => callVfs({ op: "read", handleId, offset, length }),
  write: (handleId, offset, data) => callVfs({ op: "write", handleId, offset, data }),
  setEndOfFile: (handleId, newSize) =>
    callVfs({ op: "setEndOfFile", handleId, newSize }).then(() => {}),
  setMtime: (handleId, mtimeMs) => callVfs({ op: "setMtime", handleId, mtimeMs }).then(() => {}),
  setDeleteOnClose: (handleId, flag) =>
    callVfs({ op: "setDeleteOnClose", handleId, flag }).then(() => {}),
  rename: (handleId, newRelativePath, replaceIfExists) =>
    callVfs({ op: "rename", handleId, newRelativePath, replaceIfExists }).then(() => {}),
  statHandle: (handleId) => callVfs({ op: "statHandle", handleId }),
  queryDirectory: (handleId, pattern, opts) =>
    callVfs({ op: "queryDirectory", handleId, pattern, opts }),
  fsSpace: (serverName, shareName) => callVfs({ op: "fsSpace", serverName, shareName }),
  flush: (handleId) => callVfs({ op: "flush", handleId }).then(() => {}),
  closeHandle: (handleId, abort = false) => callVfs({ op: "closeHandle", handleId, abort }),
  closeSession: (ownerSession, abortWrites) =>
    callVfs({ op: "closeSession", ownerSession, abortWrites }).then(() => {}),
};

function currentIdentity(): SmbServerIdentity {
  return {
    serverName: config.serverName,
    workgroup: config.workgroup,
    ip: config.ip,
    comment: config.comment,
    virtualNames: () => config.virtualServers,
  };
}

scope.addEventListener("message", (ev) => {
  const msg = ev.data;
  switch (msg.type) {
    case "configure":
      config = msg.config;
      break;

    case "conn-open": {
      const untaken = new UntakenAnswers();
      const mux = new SmbConnectionMux({
        directTcp: msg.directTcp,
        backend,
        connId: msg.connId,
        serversForBrowser: () => config.browserServers,
        send(bytes) {
          untaken.sent(bytes.length);
          scope.postMessage({ type: "conn-send", connId: msg.connId, data: bytes });
        },
        sent: () => untaken.room(),
        onFull(isFull) {
          scope.postMessage({ type: "conn-full", connId: msg.connId, isFull });
        },
        onFatal() {
          scope.postMessage({ type: "conn-fatal", connId: msg.connId });
        },
      });
      conns.set(msg.connId, { mux, untaken });
      break;
    }

    case "conn-data": {
      conns.get(msg.connId)?.mux.pushBytes(msg.data);
      break;
    }

    case "conn-taken": {
      conns.get(msg.connId)?.untaken.taken(msg.bytes);
      break;
    }

    case "conn-close": {
      const conn = conns.get(msg.connId);
      if (conn) {
        conns.delete(msg.connId);
        conn.untaken.end();
        void conn.mux.close(msg.abortWrites);
      }
      break;
    }

    case "answering": {
      const connIds = [...conns].flatMap(([id, { mux }]) => (mux.isAnswering ? [id] : []));
      scope.postMessage({ type: "answering-reply", reqId: msg.reqId, connIds });
      break;
    }

    case "udp-137": {
      const reply = handleNbnsDatagram(msg.data, currentIdentity());
      scope.postMessage({ type: "udp-137-reply", reqId: msg.reqId, data: reply });
      break;
    }

    case "udp-138": {
      let ann: BrowserAnnouncementEvent | null = null;
      const { replyTo } = handleBrowserDatagram(msg.data, currentIdentity(), (evAnn) => {
        ann = evAnn;
      });
      scope.postMessage({
        type: "udp-138-reply",
        reqId: msg.reqId,
        replies: replyTo,
        announcement: ann,
      });
      break;
    }

    case "build-announcements": {
      const datagrams = buildAllBrowserAnnouncements(currentIdentity());
      scope.postMessage({ type: "announcements", reqId: msg.reqId, datagrams });
      break;
    }

    case "vfs-reply": {
      const pending = pendingRpc.get(msg.rpcId);
      if (!pending) break;
      pendingRpc.delete(msg.rpcId);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new SmbStatusError(msg.status, msg.message));
      break;
    }

    case "shutdown": {
      void (async () => {
        const all = [...conns.values()];
        conns.clear();
        for (const { mux, untaken } of all) {
          untaken.end();
          await mux.close(true).catch(() => {});
        }
        scope.postMessage({ type: "shutdown-done", reqId: msg.reqId });
      })();
      break;
    }
  }
});

scope.postMessage({ type: "ready" });
