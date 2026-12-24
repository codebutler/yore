// Typed message protocol between the page side (vnet sockets + ShareHost VFS)
// and the dedicated SMB protocol module Worker (worker.ts).

import type { RpcServerInfo, RpcShareInfo } from "./rpc.ts";
import type { OpenHandleResult, SmbFileStat } from "./shares.ts";
import type { BrowserAnnouncementEvent } from "./server-dispatch.ts";

export interface SmbWorkerConfig {
  readonly serverName: string;
  readonly workgroup: string;
  readonly ip: string;
  readonly comment: string;
  readonly serverGuid: Uint8Array;
  readonly virtualServers: readonly { readonly name: string; readonly comment: string }[];
  readonly browserServers: readonly RpcServerInfo[];
}

/** Messages sent from the page to the SMB protocol worker. */
export type PageToWorkerMsg =
  | { readonly type: "configure"; readonly config: SmbWorkerConfig }
  | { readonly type: "conn-open"; readonly connId: string; readonly directTcp: boolean }
  | { readonly type: "conn-data"; readonly connId: string; readonly data: Uint8Array }
  /** So many bytes of the answers have gone out. */
  | { readonly type: "conn-taken"; readonly connId: string; readonly bytes: number }
  | { readonly type: "conn-close"; readonly connId: string; readonly abortWrites: boolean }
  /** Asks which connections have a question under way. */
  | { readonly type: "answering"; readonly reqId: number }
  | {
      readonly type: "udp-137";
      readonly reqId: number;
      readonly data: Uint8Array;
    }
  | {
      readonly type: "udp-138";
      readonly reqId: number;
      readonly data: Uint8Array;
    }
  | { readonly type: "build-announcements"; readonly reqId: number }
  | {
      readonly type: "vfs-reply";
      readonly rpcId: number;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly type: "vfs-reply";
      readonly rpcId: number;
      readonly ok: false;
      readonly status: number;
      readonly message: string;
    }
  | { readonly type: "shutdown"; readonly reqId: number };

/** VFS / backend RPC calls sent from the SMB protocol worker to the page. */
export type VfsRpcCall =
  | { readonly op: "listShares"; readonly serverName: string | null }
  | { readonly op: "findShare"; readonly serverName: string | null; readonly shareName: string }
  | {
      readonly op: "open";
      readonly params: {
        readonly ownerSession: string;
        readonly serverName: string | null;
        readonly shareName: string;
        readonly relativePath: string;
        readonly desiredAccess: number;
        readonly createDisposition: number;
        readonly createOptions: number;
      };
    }
  | {
      readonly op: "read";
      readonly handleId: number;
      readonly offset: number;
      readonly length: number;
    }
  | {
      readonly op: "write";
      readonly handleId: number;
      readonly offset: number;
      readonly data: Uint8Array;
    }
  | { readonly op: "setEndOfFile"; readonly handleId: number; readonly newSize: number }
  | { readonly op: "setMtime"; readonly handleId: number; readonly mtimeMs: number }
  | { readonly op: "setDeleteOnClose"; readonly handleId: number; readonly flag: boolean }
  | {
      readonly op: "rename";
      readonly handleId: number;
      readonly newRelativePath: string;
      readonly replaceIfExists: boolean;
    }
  | { readonly op: "statHandle"; readonly handleId: number }
  | {
      readonly op: "queryDirectory";
      readonly handleId: number;
      readonly pattern: string;
      readonly opts?: {
        readonly restart?: boolean;
        readonly single?: boolean;
        readonly maxEntries?: number;
      };
    }
  | { readonly op: "fsSpace"; readonly serverName: string | null; readonly shareName: string }
  | { readonly op: "flush"; readonly handleId: number }
  | { readonly op: "closeHandle"; readonly handleId: number; readonly abort: boolean }
  | { readonly op: "closeSession"; readonly ownerSession: string; readonly abortWrites: boolean };

/** Messages sent from the SMB protocol worker back to the page. */
export type WorkerToPageMsg =
  | { readonly type: "ready" }
  | { readonly type: "conn-send"; readonly connId: string; readonly data: Uint8Array }
  | { readonly type: "conn-fatal"; readonly connId: string }
  /** Nothing more is to be read of it, or it may be read again. */
  | { readonly type: "conn-full"; readonly connId: string; readonly isFull: boolean }
  | {
      readonly type: "answering-reply";
      readonly reqId: number;
      readonly connIds: readonly string[];
    }
  | { readonly type: "udp-137-reply"; readonly reqId: number; readonly data: Uint8Array | null }
  | {
      readonly type: "udp-138-reply";
      readonly reqId: number;
      readonly replies: readonly {
        readonly host: string;
        readonly port: number;
        readonly data: Uint8Array;
      }[];
      readonly announcement: BrowserAnnouncementEvent | null;
    }
  | {
      readonly type: "announcements";
      readonly reqId: number;
      readonly datagrams: readonly Uint8Array[];
    }
  | { readonly type: "vfs-call"; readonly rpcId: number; readonly call: VfsRpcCall }
  | { readonly type: "shutdown-done"; readonly reqId: number };

export type VfsRpcResultMap = {
  listShares: readonly RpcShareInfo[];
  findShare: { readonly name: string; readonly readOnly: boolean; readonly remark: string } | null;
  open: OpenHandleResult;
  read: Uint8Array;
  write: number;
  setEndOfFile: undefined;
  setMtime: undefined;
  setDeleteOnClose: undefined;
  rename: undefined;
  statHandle: SmbFileStat;
  queryDirectory: readonly SmbFileStat[];
  fsSpace: { readonly totalBytes: number; readonly freeBytes: number };
  flush: undefined;
  closeHandle: SmbFileStat | null;
  closeSession: undefined;
};
