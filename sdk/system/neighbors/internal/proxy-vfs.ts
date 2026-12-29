// proxy-vfs.ts — Pure headless NinePVfs adapters over the net-fs RPC surface.
// Used by sdk/system/neighbors/internal/proxy.ts to expose peer shared folders
// over 9P2000.L on port 5640 without touching gateway-local :564.

import type {
  NinePVfs,
  VfsOpenWriteOptions,
  VfsRecord,
  VfsWriteRecord,
  VfsWriter,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { MAX_BYTES } from "./protocol.ts";

const enc = new TextEncoder();

export interface NetFsProxyEntry {
  name: string;
  type: string;
  path: string;
  modifiedAt?: number;
  body?: unknown;
  size?: number;
  target?: string;
}

export interface NetFsProxyPeer {
  pubkey: string;
  hostname: string;
}

export interface NetFsProxyFacade {
  ensureNetwork?(): void | Promise<void>;
  ownIdentity(): NetFsProxyPeer | null;
  getPeers(): NetFsProxyPeer[];
  list(pubkey: string, remotePath: string): Promise<NetFsProxyEntry[]>;
  stat(pubkey: string, remotePath: string): Promise<NetFsProxyEntry | null>;
  read(pubkey: string, remotePath: string): Promise<NetFsProxyEntry | null>;
  write(pubkey: string, remotePath: string, record: Record<string, unknown>): Promise<unknown>;
}

const DATA_URL_B64 = /^data:([^;,]*);base64,(.*)$/s;
const PUBKEY_RE = /^[0-9a-f]{64}$/i;

function fsError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const seg of (path || "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

/** Convert a net-fs record body (plain text or base64 data URL) into raw bytes. */
export function bodyToBytes(body: unknown): { bytes: Uint8Array<ArrayBuffer>; mime: string } {
  if (body instanceof Uint8Array) {
    const copy = new Uint8Array(new ArrayBuffer(body.byteLength));
    copy.set(body);
    return { bytes: copy, mime: "application/octet-stream" };
  }
  if (typeof body !== "string" || body.length === 0) {
    return { bytes: new Uint8Array(new ArrayBuffer(0)), mime: "text/plain; charset=utf-8" };
  }
  const match = DATA_URL_B64.exec(body);
  if (match) {
    const mime = match[1] || "application/octet-stream";
    const b64 = match[2] ?? "";
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { bytes: out, mime };
  }
  const encoded = enc.encode(body);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return { bytes: copy, mime: "text/plain; charset=utf-8" };
}

function toVfsRecord(pubkey: string, entry: NetFsProxyEntry, fallbackPath: string): VfsRecord {
  const path = normalizePath(entry.path || fallbackPath);
  const base = path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1) || "/";
  return {
    id: `netfs:${pubkey}:${path}`,
    type: entry.type || "page",
    name: entry.name || base,
    path,
    modifiedAt: typeof entry.modifiedAt === "number" ? entry.modifiedAt : 0,
    ...(typeof entry.size === "number" ? { size: entry.size } : {}),
    ...(typeof entry.target === "string" ? { target: entry.target } : {}),
  };
}

/** The text of a file that is written here, which is what this door sends. Other
 *  bytes, and more of them than one request carries, are refused as they come:
 *  a guest hears of an error at a write, and not at the close. */
class TextToSend {
  readonly #decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  size = 0;
  text = "";

  add(bytes: Uint8Array): void {
    const size = this.size + bytes.byteLength;
    if (size > MAX_BYTES) throw fsError("ETOOBIG", "Too long for one request");
    // A copy: a decoder takes no shared memory.
    this.#take(() => this.#decoder.decode(Uint8Array.from(bytes), { stream: true }));
    this.size = size;
  }

  whole(): string {
    this.#take(() => this.#decoder.decode());
    return this.text;
  }

  #take(decode: () => string): void {
    let more: string | null = null;
    try {
      more = decode();
    } catch {
      // Not text.
    }
    // Words that would be taken for a data URL are not sent as words.
    if (more === null || more.includes("\0") || (this.text + more).startsWith("data:"))
      throw fsError("ENOTSUP", "Only text can be written here");
    this.text += more;
  }
}

async function writeRecordToText(rec: VfsWriteRecord): Promise<string> {
  if (typeof rec.body === "string") return rec.body;
  const bytes = rec.bytes ?? (rec.blob && new Uint8Array(await rec.blob.arrayBuffer()));
  const file = new TextToSend();
  if (bytes) file.add(bytes);
  return file.whole();
}

/**
 * Expose a single peer's net-fs shared tree as a NinePVfs rooted at `/`.
 *
 * Writes use buffered openWrite-on-close so 9P Tlcreate → Twrite → Tclunk
 * issues one non-overwriting net-fs KIND_WRITE RPC when the file closes.
 */
export function createPeerNinePVfs(facade: NetFsProxyFacade, pubkey: string): NinePVfs {
  const key = pubkey.toLowerCase();
  const pendingWrites = new Map<string, TextToSend>();

  const vfs: NinePVfs = {
    async stat(rawPath: string): Promise<VfsRecord | null> {
      const path = normalizePath(rawPath);
      if (path === "/") {
        return {
          id: `netfs:${key}:/`,
          type: "folder",
          name: "/",
          path: "/",
          modifiedAt: 0,
        };
      }
      const pending = pendingWrites.get(path);
      if (pending) {
        const name = path.slice(path.lastIndexOf("/") + 1);
        return {
          id: `netfs:${key}:${path}`,
          type: "page",
          name,
          path,
          modifiedAt: Date.now(),
          size: pending.size,
        };
      }
      const entry = await facade.stat(key, path);
      return entry ? toVfsRecord(key, entry, path) : null;
    },

    async list(rawPath: string): Promise<VfsRecord[]> {
      const path = normalizePath(rawPath);
      const entries = await facade.list(key, path);
      return entries.map((entry) => {
        const fallback = path === "/" ? `/${entry.name}` : `${path}/${entry.name}`;
        return toVfsRecord(key, entry, fallback);
      });
    },

    async readBlob(rawPath: string): Promise<Blob> {
      const path = normalizePath(rawPath);
      const entry = await facade.read(key, path);
      if (!entry) throw fsError("ENOENT", `Not found: ${path}`);
      const { bytes, mime } = bodyToBytes(entry.body);
      return new Blob([bytes], { type: mime });
    },

    async write(rawPath: string, rec: VfsWriteRecord): Promise<unknown> {
      const path = normalizePath(rawPath);
      const body = await writeRecordToText(rec);
      return facade.write(key, path, { type: "page", body });
    },

    async openWrite(rawPath: string, opts: VfsOpenWriteOptions): Promise<VfsWriter> {
      const path = normalizePath(rawPath);
      const existing = await facade.stat(key, path).catch(() => null);
      if (existing) {
        // net-fs host.ts enforces no-overwrite (EEXIST) and read-only updates.
        throw fsError(opts.append ? "EROFS" : "EEXIST", `Cannot overwrite ${path}`);
      }
      let state = new TextToSend();
      let failure: Error | null = null;
      pendingWrites.set(path, state);
      let closed = false;
      return {
        get size(): number {
          return state.size;
        },
        write(bytes: Uint8Array): Promise<void> {
          if (closed) return Promise.reject(fsError("EBADF", "Writer closed"));
          try {
            if (failure) throw failure;
            state.add(bytes);
            return Promise.resolve();
          } catch (error) {
            failure = error as Error;
            return Promise.reject(failure);
          }
        },
        truncate(size: number): Promise<void> {
          if (size !== 0) return Promise.reject(fsError("EROFS", "Partial truncate unsupported"));
          state = new TextToSend();
          failure = null;
          pendingWrites.set(path, state);
          return Promise.resolve();
        },
        flush(): Promise<void> {
          // Deferred until close so net-fs receives one complete write.
          return Promise.resolve();
        },
        async close(): Promise<void> {
          if (closed) return;
          closed = true;
          pendingWrites.delete(path);
          if (failure) throw failure;
          await facade.write(key, path, { type: "page", body: state.whole() });
        },
      };
    },

    mkdir(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote mkdir is not supported by net-fs"));
    },
    remove(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote remove is not supported by net-fs"));
    },
    move(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote move is not supported by net-fs"));
    },
  };

  return vfs;
}

/** Build deduplicated top-level folder names for online peers (self + roster). */
export function buildNeighborDirectoryMap(facade: NetFsProxyFacade): Map<string, NetFsProxyPeer> {
  const byPubkey = new Map<string, NetFsProxyPeer>();
  const own = facade.ownIdentity();
  if (own && PUBKEY_RE.test(own.pubkey)) {
    byPubkey.set(own.pubkey.toLowerCase(), {
      pubkey: own.pubkey.toLowerCase(),
      hostname: own.hostname || own.pubkey.slice(0, 12),
    });
  }
  for (const peer of facade.getPeers()) {
    if (!PUBKEY_RE.test(peer.pubkey)) continue;
    const key = peer.pubkey.toLowerCase();
    if (!byPubkey.has(key)) {
      byPubkey.set(key, {
        pubkey: key,
        hostname: peer.hostname || key.slice(0, 12),
      });
    }
  }

  const nameCounts = new Map<string, number>();
  for (const peer of byPubkey.values()) {
    const lower = peer.hostname.toLowerCase();
    nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
  }

  const out = new Map<string, NetFsProxyPeer>();
  for (const peer of byPubkey.values()) {
    const lower = peer.hostname.toLowerCase();
    const label =
      (nameCounts.get(lower) ?? 0) > 1
        ? `${peer.hostname}-${peer.pubkey.slice(0, 8)}`
        : peer.hostname;
    out.set(label, peer);
  }
  return out;
}

/**
 * Multi-peer NinePVfs rooted at `/`, exposing every known neighbor as a top-level
 * directory (`/<hostname>/...` or `/<64-hex-pubkey>/...`). Used when a guest
 * mounts the gateway IPv4/LAN address without specifying an `aname`.
 */
export function createNeighborsNinePVfs(facade: NetFsProxyFacade): NinePVfs {
  const peerVfsCache = new Map<string, NinePVfs>();
  function vfsFor(pubkey: string): NinePVfs {
    const key = pubkey.toLowerCase();
    let cached = peerVfsCache.get(key);
    if (!cached) {
      cached = createPeerNinePVfs(facade, key);
      peerVfsCache.set(key, cached);
    }
    return cached;
  }

  function splitPeerPath(
    rawPath: string,
  ): { pubkey: string; subPath: string; label: string } | null {
    const path = normalizePath(rawPath);
    if (path === "/") return null;
    const rest = path.slice(1);
    const slash = rest.indexOf("/");
    const head = slash < 0 ? rest : rest.slice(0, slash);
    const tail = slash < 0 ? "/" : normalizePath(rest.slice(slash));
    if (PUBKEY_RE.test(head)) {
      return { pubkey: head.toLowerCase(), subPath: tail, label: head.toLowerCase() };
    }
    const dir = buildNeighborDirectoryMap(facade);
    const exact = dir.get(head);
    if (exact) return { pubkey: exact.pubkey, subPath: tail, label: head };
    const lowerHead = head.toLowerCase();
    for (const [label, peer] of dir) {
      if (label.toLowerCase() === lowerHead) {
        return { pubkey: peer.pubkey, subPath: tail, label };
      }
    }
    return null;
  }

  return {
    async stat(rawPath: string): Promise<VfsRecord | null> {
      const path = normalizePath(rawPath);
      if (path === "/") {
        return { id: "netfs:root", type: "folder", name: "/", path: "/", modifiedAt: 0 };
      }
      const target = splitPeerPath(path);
      if (!target) return null;
      if (target.subPath === "/") {
        return {
          id: `netfs:${target.pubkey}:/`,
          type: "folder",
          name: target.label,
          path: `/${target.label}`,
          modifiedAt: 0,
        };
      }
      const rec = await vfsFor(target.pubkey).stat(target.subPath);
      if (!rec) return null;
      return {
        ...rec,
        path: `/${target.label}${rec.path}`,
      };
    },

    async list(rawPath: string): Promise<VfsRecord[]> {
      const path = normalizePath(rawPath);
      if (path === "/") {
        const dir = buildNeighborDirectoryMap(facade);
        return [...dir.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([label, peer]) => ({
            id: `netfs:${peer.pubkey}:/`,
            type: "folder",
            name: label,
            path: `/${label}`,
            modifiedAt: 0,
          }));
      }
      const target = splitPeerPath(path);
      if (!target) throw fsError("ENOENT", `Unknown neighbor: ${path}`);
      const kids = await vfsFor(target.pubkey).list(target.subPath);
      return kids.map((kid) => ({
        ...kid,
        path: `/${target.label}${kid.path}`,
      }));
    },

    async readBlob(rawPath: string): Promise<Blob> {
      const target = splitPeerPath(rawPath);
      if (!target || target.subPath === "/") throw fsError("EISDIR", rawPath);
      return vfsFor(target.pubkey).readBlob(target.subPath);
    },

    async write(rawPath: string, rec: VfsWriteRecord): Promise<unknown> {
      const target = splitPeerPath(rawPath);
      if (!target || target.subPath === "/") throw fsError("EROFS", rawPath);
      return vfsFor(target.pubkey).write(target.subPath, rec);
    },

    async openWrite(rawPath: string, opts: VfsOpenWriteOptions): Promise<VfsWriter> {
      const target = splitPeerPath(rawPath);
      if (!target || target.subPath === "/") throw fsError("EROFS", rawPath);
      const peerVfs = vfsFor(target.pubkey);
      if (!peerVfs.openWrite) throw fsError("EROFS", rawPath);
      return peerVfs.openWrite(target.subPath, opts);
    },

    mkdir(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote mkdir is not supported by net-fs"));
    },
    remove(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote remove is not supported by net-fs"));
    },
    move(): Promise<unknown> {
      return Promise.reject(fsError("EROFS", "Remote move is not supported by net-fs"));
    },
  };
}
