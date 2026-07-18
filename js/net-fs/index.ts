// netFS — VFS backend that serves remote peers' filesystems under
// /Network. Routes sub-paths to a peer (resolved by hostname) via
// js/net-fs/client.js. The peer host only exposes folders it shares,
// so every folder visible under `<peer>/` is a shared folder; files
// inside those folders are writable.
//
// Sub-path convention (relative to the /Network mount):
//   '/'                              → list of peers (one folder per peer)
//   '/<hostname>'                    → that peer's shared-folder list
//   '/<hostname>/Shared/foo.md'      → remote-relative '/Shared/foo.md'
//
// Stable inode ids — survive peer hostname renames:
//   'netfs:'                         → /Network itself
//   'netfs:<pubkey>:/'               → /Network/<hostname>
//   'netfs:<pubkey>:<remotePath>'    → file/folder inside that peer

import * as client from "./client.ts";
import { getRoster } from "./lobby.ts";
import { buildNameIndex } from "./peer-names.ts";

// ── Path helpers ─────────────────────────────────────────────────────

function splitSegments(sub: string) {
  if (!sub || sub === "/") return [];
  return sub.replace(/^\/+/, "").split("/");
}

// '/Alice/Documents/foo' → { hostname: 'Alice', remote: '/Documents/foo' }
// '/Alice'              → { hostname: 'Alice', remote: '/' }
// '/'                   → { hostname: null,    remote: '/' }
function splitPeerPath(sub: string) {
  const segs = splitSegments(sub);
  if (segs.length === 0) return { hostname: null, remote: "/" };
  return {
    hostname: segs[0],
    remote: "/" + segs.slice(1).join("/"),
  };
}

function resolveHostname(hostname: string) {
  const idx = buildNameIndex(getRoster());
  return idx.get(hostname) || null; // { hostname, pubkey, peerId } or null
}

function idFor(pubkey: string, remotePath: string) {
  if (!pubkey) return "netfs:";
  return "netfs:" + pubkey + ":" + (remotePath || "/");
}

// 'netfs:<pubkey>:<remotePath>' → { pubkey, remotePath }
// 'netfs:'                       → { pubkey: null, remotePath: '/' }
function parseId(id: string) {
  if (id === "netfs:" || id === "netfs") return { pubkey: null, remotePath: "/" };
  const rest = id.slice("netfs:".length);
  const colon = rest.indexOf(":");
  if (colon < 0) return null;
  return {
    pubkey: rest.slice(0, colon),
    remotePath: rest.slice(colon + 1) || "/",
  };
}

// Shape a remote entry as it'd look at sub-path `<hostname>/<remotePath>`.
// Strips host-supplied id; we stamp our own.
type RemoteEntry = { path?: string; name?: string } & Record<string, unknown>;

function shapeRemoteEntry(remoteEntry: RemoteEntry, pubkey: string, hostname: string) {
  const remotePath =
    remoteEntry.path && remoteEntry.path !== "/" ? remoteEntry.path : "/" + remoteEntry.name;
  const localSub = "/" + hostname + (remotePath === "/" ? "" : remotePath);
  return {
    ...remoteEntry,
    id: idFor(pubkey, remotePath),
    path: localSub,
  };
}

function peerFolderEntry({ hostname, pubkey }: { hostname: string; pubkey: string }) {
  return {
    id: idFor(pubkey, "/"),
    name: hostname,
    type: "folder",
    path: "/" + hostname,
    icon: "px-computer",
  };
}

function rootEntry() {
  return { id: "netfs:", name: "Network", type: "folder", path: "/", icon: "px-server" };
}

// ── Backend interface ────────────────────────────────────────────────

export const netFS = {
  name: "netFS",

  // Stable-id ownership: any inode minted by us starts with 'netfs:'.
  ownsId(id: string) {
    return typeof id === "string" && id.startsWith("netfs:");
  },

  isWritablePath(sub: string) {
    // Any file path at least one segment deep inside a peer's shared
    // folder. The peer host enforces the actual per-folder policy (a
    // non-shared folder simply doesn't appear in listings, so the
    // client can only construct a writable path that IS shared).
    const { hostname, remote } = splitPeerPath(sub);
    if (!hostname) return false;
    const segs = remote.split("/").filter(Boolean);
    return segs.length >= 2;
  },

  async list(sub: string) {
    const { hostname, remote } = splitPeerPath(sub);
    if (!hostname) {
      // /Network root — one folder per online peer.
      const idx = buildNameIndex(getRoster());
      return [...idx.entries()].map(([name, peer]) => ({
        ...peerFolderEntry({ hostname: name, pubkey: peer.pubkey }),
      }));
    }
    const peer = resolveHostname(hostname);
    if (!peer) return [];
    let entries: unknown[];
    try {
      entries = await client.list(peer.pubkey, remote);
    } catch {
      return [];
    }
    return entries.map((e) => shapeRemoteEntry(e as RemoteEntry, peer.pubkey, hostname));
  },

  async stat(sub: string) {
    const { hostname, remote } = splitPeerPath(sub);
    if (!hostname) return rootEntry();
    const peer = resolveHostname(hostname);
    if (!peer) return null;
    if (remote === "/") return peerFolderEntry({ hostname, pubkey: peer.pubkey });
    // For file/folder entries inside a peer: fetch with body via client.read
    // so that consumers calling vfs.read(path) get the body the same way
    // they would for a local userFS file.
    let rec: unknown;
    try {
      rec = await client.read(peer.pubkey, remote);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return null;
      throw e;
    }
    if (!rec) return null;
    return shapeRemoteEntry(rec as RemoteEntry, peer.pubkey, hostname);
  },

  async read(sub: string) {
    const r = await this.stat(sub);
    if (!r) {
      const err = new Error("ENOENT: " + sub) as Error & { code: string };
      err.code = "ENOENT";
      throw err;
    }
    return r;
  },

  async write(sub: string, record: { type?: string; body?: unknown; creator?: unknown }) {
    const { hostname, remote } = splitPeerPath(sub);
    if (!hostname) throwErofs(sub);
    if (!this.isWritablePath(sub)) throwErofs(sub);
    const peer = resolveHostname(hostname);
    if (!peer) {
      const err = new Error("EOFFLINE: peer not online") as Error & { code: string };
      err.code = "EOFFLINE";
      throw err;
    }
    // The host only accepts `body` (+ optional type/creator). Strip
    // anything else to keep the wire payload predictable.
    const payload: { type: string; body: unknown; creator?: string } = {
      type: record?.type || "page",
      body: record?.body,
    };
    if (typeof record?.creator === "string") payload.creator = record.creator;
    await client.write(peer.pubkey, remote, payload);
    // Synthesize the new entry locally — the host only echoes the path.
    return {
      id: idFor(peer.pubkey, remote),
      name: remote.slice(remote.lastIndexOf("/") + 1),
      type: payload.type,
      path: "/" + hostname + remote,
      modifiedAt: Date.now(),
    };
  },

  async mkdir(sub: string) {
    // No remote mkdir in v1.
    throwErofs(sub);
  },

  async patch(sub: string) {
    throwErofs(sub);
  },

  async move(srcSub: string) {
    throwErofs(srcSub);
  },

  async remove(sub: string) {
    throwErofs(sub);
  },

  // ── Id-keyed ──────────────────────────────────────────────────────

  async statById(id: string) {
    const parsed = parseId(id);
    if (!parsed) return null;
    if (parsed.pubkey == null) return rootEntry();
    // Find the peer by pubkey, then fall through to a path-based stat
    // using the current hostname.
    const peer = getRoster().find((p) => p.pubkey === parsed.pubkey);
    if (!peer) return null;
    if (parsed.remotePath === "/") {
      return peerFolderEntry({ hostname: peer.hostname, pubkey: peer.pubkey });
    }
    return this.stat("/" + peer.hostname + parsed.remotePath);
  },

  async readById(id: string) {
    const r = await this.statById(id);
    if (!r) {
      const err = new Error("ENOENT: id " + id) as Error & { code: string };
      err.code = "ENOENT";
      throw err;
    }
    return r;
  },

  async writeById(id: string) {
    throwErofs("id " + id);
  },
  async patchById(id: string) {
    throwErofs("id " + id);
  },
  async removeById(id: string) {
    throwErofs("id " + id);
  },
  async renameById(id: string) {
    throwErofs("id " + id);
  },

  async pathFor(id: string) {
    const parsed = parseId(id);
    if (!parsed) return null;
    if (parsed.pubkey == null) return "/";
    const peer = getRoster().find((p) => p.pubkey === parsed.pubkey);
    if (!peer) return null;
    return "/" + peer.hostname + (parsed.remotePath === "/" ? "" : parsed.remotePath);
  },
};

function throwErofs(sub: string): never {
  const err = new Error("EROFS: " + sub) as Error & { code: string };
  err.code = "EROFS";
  throw err;
}
