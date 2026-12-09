// YoreNet-neighbors-in-SMB-Network-Neighborhood: exposes each online YoreNet
// peer with shared folders as a read-only virtual SMB server on Yore's virtual
// LAN (registered in NBNS :137, announced on Browser :138, routed by NetBIOS
// Called Name / UNC `\\<peer>\<share>` / srvsvc `ServerUnc`), gatewaying reads
// to yfp:// (sdk/system/neighbors/internal/client.ts).
//
// Zero cost when no VM is on the LAN or no YoreNet peer is online. Every write
// attempt to a peer share returns NTSTATUS.MEDIA_WRITE_PROTECTED.

import { mimeForName } from "../../files/internal/mime.ts";
import { FILE_ATTR, NTSTATUS } from "./types.ts";
import { toNetBiosName } from "./netbios.ts";
import { parseSmbRelativePath, matchSmbPattern, sameSmbName } from "./names.ts";
import { STYPE, type RpcServerInfo, type RpcShareInfo } from "./rpc.ts";
import {
  ACCESS_MASK,
  CREATE_ACTION,
  CREATE_DISP,
  SmbStatusError,
  type OpenHandleResult,
  type SmbFileStat,
} from "./shares.ts";
import { dbg } from "./debug.ts";

export const MAX_SMB_PEERS = 8;

export interface SmbPeerInfo {
  readonly pubkey: string;
  readonly hostname: string;
}

export interface SmbPeerFs {
  list(pubkey: string, remotePath: string): Promise<unknown[]>;
  stat(pubkey: string, remotePath: string): Promise<unknown>;
  read(pubkey: string, remotePath: string): Promise<unknown>;
}

export interface SmbPeerGatewayDeps {
  readonly peers: {
    list(): readonly SmbPeerInfo[];
    onChange(fn: () => void): () => void;
    onShareListChange(fn: (pubkey: string) => void): () => void;
  };
  readonly peerFs: SmbPeerFs;
  readonly selfPubkey: () => string | null;
  readonly hostName: () => string;
  readonly onUpdate?: () => void;
}

interface RemotePeerRecord {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly path?: unknown;
  readonly type?: unknown;
  readonly size?: unknown;
  readonly modifiedAt?: unknown;
  readonly createdAt?: unknown;
  readonly hidden?: unknown;
  readonly blob?: unknown;
  readonly body?: unknown;
}

interface PeerShare {
  readonly name: string;
  readonly remotePath: string;
}

interface PeerServerEntry {
  readonly pubkey: string;
  readonly serverName: string; // Uppercase 1..15-char NetBIOS name
  readonly comment: string;
  shares: PeerShare[];
}

interface PeerOpenHandle {
  readonly handleId: number;
  readonly ownerSession: string;
  readonly pubkey: string;
  readonly remotePath: string;
  readonly isDir: boolean;
  readonly stat: SmbFileStat;
  bytes: Uint8Array | null;
  dirEntries: SmbFileStat[] | null;
  dirCursor: number;
}

/** High-bit offset so peer gateway handle IDs never collide with local ShareHost IDs. */
const PEER_HANDLE_BASE = 0x4000_0000;

function recordToBytes(rec: unknown): Promise<Uint8Array> {
  if (!rec || typeof rec !== "object") return Promise.resolve(new Uint8Array(0));
  const r = rec as RemotePeerRecord;
  if (r.blob instanceof Blob) return r.blob.arrayBuffer().then((b) => new Uint8Array(b));
  if (r.blob instanceof Uint8Array) return Promise.resolve(r.blob.slice());
  if (typeof r.body === "string") {
    const m = /^data:[^;,]*;base64,(.*)$/s.exec(r.body);
    if (m) {
      try {
        const bin = atob(m[1] ?? "");
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return Promise.resolve(out);
      } catch {
        return Promise.resolve(new Uint8Array(0));
      }
    }
    return Promise.resolve(new TextEncoder().encode(r.body));
  }
  return Promise.resolve(new Uint8Array(0));
}

function peerStatOf(r: RemotePeerRecord, fallbackName: string): SmbFileStat {
  const isDir = r.type === "folder";
  const name = typeof r.name === "string" && r.name ? r.name : fallbackName;
  const size = isDir ? 0 : typeof r.size === "number" ? r.size : 0;
  const mtime = typeof r.modifiedAt === "number" ? r.modifiedAt : Date.now();
  const ctime = typeof r.createdAt === "number" ? r.createdAt : mtime;
  let hash = 0x811c9dc5n;
  const key = typeof r.id === "string" ? r.id : typeof r.path === "string" ? r.path : name;
  for (let i = 0; i < key.length; i++) {
    hash ^= BigInt(key.charCodeAt(i));
    hash = (hash * 0x01000193n) & 0xffffffffffffffffn;
  }
  return {
    name,
    isDir,
    size,
    allocationSize: isDir ? 0 : Math.ceil(size / 4096) * 4096,
    attributes: isDir ? FILE_ATTR.DIRECTORY : FILE_ATTR.READONLY | FILE_ATTR.ARCHIVE,
    createdMs: ctime,
    modifiedMs: mtime,
    indexNumber: hash || 1n,
  };
}

/**
 * Exposes online YoreNet peers as read-only virtual SMB servers on the virtual
 * LAN. Runs alongside local `ShareHost` and intercepts handles >= `PEER_HANDLE_BASE`.
 */
export class SmbPeerGateway {
  readonly #deps: SmbPeerGatewayDeps;
  readonly #byName = new Map<string, PeerServerEntry>();
  readonly #byPubkey = new Map<string, PeerServerEntry>();
  readonly #handles = new Map<number, PeerOpenHandle>();
  #nextHandleId = PEER_HANDLE_BASE;
  #unsubPeers: (() => void) | null = null;
  #unsubShares: (() => void) | null = null;
  #started = false;

  constructor(deps: SmbPeerGatewayDeps) {
    this.#deps = deps;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#unsubPeers = this.#deps.peers.onChange(() => {
      void this.sync();
    });
    this.#unsubShares = this.#deps.peers.onShareListChange((pubkey) => {
      void this.#refreshPeerShares(pubkey);
    });
    void this.sync();
  }

  stop(): void {
    this.#started = false;
    this.#unsubPeers?.();
    this.#unsubPeers = null;
    this.#unsubShares?.();
    this.#unsubShares = null;
    this.#byName.clear();
    this.#byPubkey.clear();
    this.#handles.clear();
  }

  /** Virtual NetBIOS server names owned by the peer gateway (for NBNS + Browser + excluding from SmbNeighbors). */
  virtualServers(): readonly { readonly name: string; readonly comment: string }[] {
    return [...this.#byName.values()].map((p) => ({ name: p.serverName, comment: p.comment }));
  }

  ownNames(): ReadonlySet<string> {
    return new Set(this.#byName.keys());
  }

  browserServerInfos(): readonly RpcServerInfo[] {
    return [...this.#byName.values()].map((p) => ({
      name: p.serverName,
      majorVersion: 5,
      minorVersion: 1,
      serverType: 0x00001003,
      comment: p.comment,
    }));
  }

  /** True if `serverName` names an active YoreNet peer virtual SMB server. */
  hasServer(serverName: string | null): boolean {
    if (!serverName) return false;
    return this.#byName.has(serverName.replace(/^\\+/, "").toUpperCase());
  }

  /** True if `handleId` belongs to the peer gateway rather than local ShareHost. */
  ownsHandle(handleId: number): boolean {
    return handleId >= PEER_HANDLE_BASE;
  }

  async sync(): Promise<void> {
    if (!this.#started) return;
    const self = this.#deps.selfPubkey();
    const hostUpper = toNetBiosName(this.#deps.hostName(), "YORE");
    const peers = this.#deps.peers
      .list()
      .filter((p) => p.pubkey !== self)
      .slice(0, MAX_SMB_PEERS);

    const keep = new Set<string>();
    const takenNames = new Set<string>([hostUpper]);
    let changed = false;

    for (const p of peers) {
      keep.add(p.pubkey);
      const existing = this.#byPubkey.get(p.pubkey);
      if (existing) {
        takenNames.add(existing.serverName);
        continue;
      }
      let base = toNetBiosName(p.hostname, "PEER");
      if (takenNames.has(base)) {
        const suffix = p.pubkey.slice(0, 3).toUpperCase();
        base = toNetBiosName(`${base.slice(0, 11)}-${suffix}`, "PEER");
      }
      takenNames.add(base);
      const entry: PeerServerEntry = {
        pubkey: p.pubkey,
        serverName: base,
        comment: `${p.hostname} (YoreNet)`,
        shares: [],
      };
      this.#byPubkey.set(p.pubkey, entry);
      this.#byName.set(base, entry);
      changed = true;
      await this.#refreshPeerShares(p.pubkey);
    }

    for (const [pk, entry] of this.#byPubkey) {
      if (!keep.has(pk)) {
        this.#byPubkey.delete(pk);
        this.#byName.delete(entry.serverName);
        changed = true;
      }
    }

    if (changed) {
      dbg(`peer gateway synced: ${[...this.#byName.keys()].join(", ") || "(none)"}`);
      this.#deps.onUpdate?.();
    }
  }

  async #refreshPeerShares(pubkey: string): Promise<void> {
    const entry = this.#byPubkey.get(pubkey);
    if (!entry) return;
    try {
      const rows = await this.#deps.peerFs.list(pubkey, "/");
      const shares: PeerShare[] = [];
      for (const raw of rows) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as RemotePeerRecord;
        if (r.type !== "folder" || r.hidden) continue;
        const name = typeof r.name === "string" ? r.name : "";
        const path = typeof r.path === "string" ? r.path : `/${name}`;
        if (!name) continue;
        shares.push({ name, remotePath: path });
      }
      entry.shares = shares;
    } catch {
      entry.shares = [];
    }
  }

  async listShares(serverName: string): Promise<readonly RpcShareInfo[]> {
    const entry = this.#byName.get(serverName.replace(/^\\+/, "").toUpperCase());
    if (!entry) return [];
    if (entry.shares.length === 0) await this.#refreshPeerShares(entry.pubkey);
    return [
      ...entry.shares.map((s) => ({
        name: s.name,
        type: STYPE.DISKTREE,
        remark: entry.comment,
      })),
      { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
    ];
  }

  async findShare(
    serverName: string,
    shareName: string,
  ): Promise<{
    readonly name: string;
    readonly readOnly: boolean;
    readonly remark: string;
  } | null> {
    const entry = this.#byName.get(serverName.replace(/^\\+/, "").toUpperCase());
    if (!entry) return null;
    if (entry.shares.length === 0) await this.#refreshPeerShares(entry.pubkey);
    const hit = entry.shares.find((s) => sameSmbName(s.name, shareName));
    if (!hit) return null;
    return { name: hit.name, readOnly: true, remark: entry.comment };
  }

  async open(params: {
    readonly ownerSession: string;
    readonly serverName: string;
    readonly shareName: string;
    readonly relativePath: string;
    readonly desiredAccess: number;
    readonly createDisposition: number;
    readonly createOptions: number;
  }): Promise<OpenHandleResult> {
    const wantsWrite =
      (params.desiredAccess &
        (ACCESS_MASK.FILE_WRITE_DATA |
          ACCESS_MASK.FILE_APPEND_DATA |
          ACCESS_MASK.DELETE |
          ACCESS_MASK.GENERIC_WRITE |
          ACCESS_MASK.GENERIC_ALL)) !==
        0 ||
      params.createDisposition === CREATE_DISP.CREATE ||
      params.createDisposition === CREATE_DISP.OVERWRITE ||
      params.createDisposition === CREATE_DISP.OVERWRITE_IF ||
      params.createDisposition === CREATE_DISP.SUPERSEDE;
    if (wantsWrite) {
      throw new SmbStatusError(NTSTATUS.MEDIA_WRITE_PROTECTED, "YoreNet peer shares are read-only");
    }

    const entry = this.#byName.get(params.serverName.replace(/^\\+/, "").toUpperCase());
    if (!entry) throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "unknown peer server");
    const share = entry.shares.find((s) => sameSmbName(s.name, params.shareName));
    if (!share) throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "unknown peer share");

    const parsed = parseSmbRelativePath(params.relativePath);
    if (!parsed.ok) throw new SmbStatusError(NTSTATUS.OBJECT_NAME_INVALID, "invalid path");
    if (parsed.stream !== null) throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, "no ADS");

    let curPath = share.remotePath;
    let stat: SmbFileStat = {
      name: share.name,
      isDir: true,
      size: 0,
      allocationSize: 0,
      attributes: FILE_ATTR.DIRECTORY,
      createdMs: Date.now(),
      modifiedMs: Date.now(),
      indexNumber: 1n,
    };

    for (const seg of parsed.segments) {
      const children = await this.#deps.peerFs.list(entry.pubkey, curPath);
      const hit = children.find((raw) => {
        if (!raw || typeof raw !== "object") return false;
        const r = raw as RemotePeerRecord;
        return !r.hidden && typeof r.name === "string" && sameSmbName(r.name, seg);
      }) as RemotePeerRecord | undefined;
      if (!hit) throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, `not found: ${seg}`);
      curPath = typeof hit.path === "string" ? hit.path : `${curPath}/${seg}`;
      stat = peerStatOf(hit, seg);
    }

    const handleId = this.#nextHandleId++;
    this.#handles.set(handleId, {
      handleId,
      ownerSession: params.ownerSession,
      pubkey: entry.pubkey,
      remotePath: curPath,
      isDir: stat.isDir,
      stat,
      bytes: null,
      dirEntries: null,
      dirCursor: 0,
    });
    void mimeForName;
    return { handleId, createAction: CREATE_ACTION.OPENED, stat };
  }

  async read(handleId: number, offset: number, length: number): Promise<Uint8Array> {
    const h = this.#handles.get(handleId);
    if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad peer handle");
    if (h.isDir) throw new SmbStatusError(NTSTATUS.FILE_IS_A_DIRECTORY, "is directory");
    if (h.bytes === null) {
      const rec = await this.#deps.peerFs.read(h.pubkey, h.remotePath);
      h.bytes = await recordToBytes(rec);
    }
    if (offset >= h.bytes.length) return new Uint8Array(0);
    return h.bytes.subarray(offset, Math.min(h.bytes.length, offset + length));
  }

  async queryDirectory(
    handleId: number,
    pattern: string,
    opts?: { readonly restart?: boolean; readonly single?: boolean; readonly maxEntries?: number },
  ): Promise<readonly SmbFileStat[]> {
    const h = this.#handles.get(handleId);
    if (!h) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad peer handle");
    if (!h.isDir) throw new SmbStatusError(NTSTATUS.NOT_A_DIRECTORY, "not a directory");
    if (h.dirEntries === null || opts?.restart) {
      const rows = await this.#deps.peerFs.list(h.pubkey, h.remotePath);
      const out: SmbFileStat[] = [];
      const dot: SmbFileStat = { ...h.stat, name: "." };
      const dotdot: SmbFileStat = { ...h.stat, name: ".." };
      if (matchSmbPattern(".", pattern)) out.push(dot);
      if (matchSmbPattern("..", pattern)) out.push(dotdot);
      for (const raw of rows) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as RemotePeerRecord;
        if (r.hidden || typeof r.name !== "string") continue;
        if (!matchSmbPattern(r.name, pattern)) continue;
        out.push(peerStatOf(r, r.name));
      }
      h.dirEntries = out;
      h.dirCursor = 0;
    }
    if (h.dirCursor >= h.dirEntries.length) return [];
    const limit = opts?.single ? 1 : (opts?.maxEntries ?? 128);
    const slice = h.dirEntries.slice(h.dirCursor, h.dirCursor + limit);
    h.dirCursor += slice.length;
    return slice;
  }

  statHandle(handleId: number): Promise<SmbFileStat> {
    const h = this.#handles.get(handleId);
    if (!h) return Promise.reject(new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad peer handle"));
    return Promise.resolve(h.stat);
  }

  closeHandle(handleId: number): Promise<SmbFileStat | null> {
    const h = this.#handles.get(handleId);
    if (!h) return Promise.resolve(null);
    this.#handles.delete(handleId);
    return Promise.resolve(h.stat);
  }

  closeSession(ownerSession: string): void {
    for (const [id, h] of this.#handles) {
      if (h.ownerSession === ownerSession) this.#handles.delete(id);
    }
  }
}
