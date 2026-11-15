// netFS — VFS backend that serves remote peers' filesystems under
// /Neighbors. Routes sub-paths to a peer (resolved by hostname) via
// sdk/system/neighbors/internal/client.js. The peer host only exposes folders it shares,
// so every folder visible under `<peer>/` is a shared folder; files
// inside those folders are writable.
//
// When file sharing is on, the local machine appears in the /Neighbors
// root too (self first). Requests to our own pubkey loop back through
// the host via client.resolvePeer → SELF — same path peers take.
//
// Sub-path convention (relative to the /Neighbors mount):
//   '/'                              → list of peers (one folder per peer)
//   '/<hostname>'                    → that peer's shared-folder list
//   '/<hostname>/Shared/foo.md'      → remote-relative '/Shared/foo.md'
//
// Stable inode ids — survive peer hostname renames:
//   'netfs:'                         → /Neighbors itself
//   'netfs:<pubkey>:/'               → /Neighbors/<hostname>
//   'netfs:<pubkey>:<remotePath>'    → file/folder inside that peer

import { promiseFrom } from "../std/promise.ts";
import * as client from "./neighbors/internal/client.ts";
import { getRoster } from "./neighbors/internal/lobby.ts";
import { buildNameIndex, listingPeers, type Peer } from "./neighbors/internal/peer-names.ts";
import { getIdentitySync, getSharingEnabledSync } from "./neighbors/identity.ts";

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

// Peers shown under /Neighbors: remote roster, plus self when sharing is on.
function neighborPeers(): Peer[] {
  const roster = getRoster().map((p) => ({ hostname: p.hostname, pubkey: p.pubkey }));
  const id = getSharingEnabledSync() ? getIdentitySync() : null;
  const me = id ? { hostname: id.hostname, pubkey: id.pubkey } : null;
  return listingPeers(roster, me);
}

function nameIndex() {
  return buildNameIndex(neighborPeers());
}

function resolveHostname(hostname: string) {
  return nameIndex().get(hostname) || null; // { hostname, pubkey } or null
}

export function folderNameForPubkey(pubkey: string): string | null {
  for (const [name, peer] of nameIndex()) {
    if (peer.pubkey === pubkey) return name;
  }
  return null;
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
    remoteEntry.path && remoteEntry.path !== "/"
      ? remoteEntry.path
      : "/" + String(remoteEntry.name);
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
  return {
    id: "netfs:",
    name: "Neighbors",
    type: "folder",
    path: "/",
    icon: "px-building-community",
  };
}

// Lazy dial: any browse (list) of /Neighbors' root (Filer, terminal, the
// Desktop alias, …) should nudge the network online without the caller knowing
// that's a thing — see net-fs/bootstrap.ts's ensureNetworkForBrowse for the
// idempotent, non-throwing dial itself. Dynamic import keeps this module
// (and the wider VFS backend graph) importable headless under bun test —
// bootstrap.ts pulls in the network/lobby/host stack, which isn't leaf-safe.
// Fire-and-forget: no await, so a slow/failed dial never blocks a listing.
// ensureNetworkForBrowse() no-ops once already online/connecting, so a
// roster change → vfsInvalidate('/Neighbors') → relist → this call again
// can't loop.
function kickNetworkForBrowse() {
  import("./neighbors/internal/bootstrap.ts")
    .then((m) => {
      m.ensureNetworkForBrowse();
    })
    .catch((e: unknown) => {
      console.warn("[net-fs] ensureNetworkForBrowse failed:", e);
    });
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
      // /Neighbors root — self (when sharing is on) first, then online peers.
      // Any browse of the root (any caller — desktop alias, Filer, terminal)
      // nudges the network online; see kickNetworkForBrowse above.
      kickNetworkForBrowse();
      const peers = neighborPeers();
      const idx = buildNameIndex(peers);
      const me = getSharingEnabledSync() ? getIdentitySync() : null;
      const out: ReturnType<typeof peerFolderEntry>[] = [];
      if (me) {
        for (const [name, peer] of idx) {
          if (peer.pubkey === me.pubkey) {
            out.push(peerFolderEntry({ hostname: name, pubkey: peer.pubkey }));
            break;
          }
        }
      }
      for (const [name, peer] of idx) {
        if (me && peer.pubkey === me.pubkey) continue;
        out.push(peerFolderEntry({ hostname: name, pubkey: peer.pubkey }));
      }
      return out;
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
    // NOTE: deliberately no kickNetworkForBrowse() here. stat('/Neighbors')
    // happens during ordinary UI rendering that is NOT a browse — the desktop
    // resolves its Neighbors alias (resolveAlias → stat of the target) on every
    // rerender, i.e. at boot — so dialing from stat would auto-dial the fabric
    // on load. The dial belongs on list() (an actual browse).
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
      throw new YoreError(`No such file: ${sub}`, "ENOENT");
    }
    return r;
  },

  async write(
    sub: string,
    record: { type?: string; body?: unknown; creator?: unknown } | null | undefined,
  ) {
    const { hostname, remote } = splitPeerPath(sub);
    if (!hostname) throwErofs(sub);
    if (!this.isWritablePath(sub)) throwErofs(sub);
    const peer = resolveHostname(hostname);
    if (!peer) {
      throw new YoreError("Peer is not online", "EOFFLINE");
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

  mkdir(sub: string) {
    return promiseFrom(() => {
      // No remote mkdir in v1.
      throwErofs(sub);
    });
  },

  patch(sub: string) {
    return promiseFrom(() => {
      throwErofs(sub);
    });
  },

  move(srcSub: string) {
    return promiseFrom(() => {
      throwErofs(srcSub);
    });
  },

  remove(sub: string) {
    return promiseFrom(() => {
      throwErofs(sub);
    });
  },

  // ── Id-keyed ──────────────────────────────────────────────────────

  async statById(id: string) {
    const parsed = parseId(id);
    if (!parsed) return null;
    if (parsed.pubkey == null) return rootEntry();
    // Resolve the current folder name (collision suffix included), then
    // fall through to a path-based stat. Includes self when sharing is on.
    const folderName = folderNameForPubkey(parsed.pubkey);
    if (!folderName) return null;
    if (parsed.remotePath === "/") {
      return peerFolderEntry({ hostname: folderName, pubkey: parsed.pubkey });
    }
    return this.stat("/" + folderName + parsed.remotePath);
  },

  async readById(id: string) {
    const r = await this.statById(id);
    if (!r) {
      throw new YoreError(`No file with id ${id}`, "ENOENT");
    }
    return r;
  },

  writeById(id: string) {
    return promiseFrom(() => {
      throwErofs("id " + id);
    });
  },
  patchById(id: string) {
    return promiseFrom(() => {
      throwErofs("id " + id);
    });
  },
  removeById(id: string) {
    return promiseFrom(() => {
      throwErofs("id " + id);
    });
  },
  renameById(id: string) {
    return promiseFrom(() => {
      throwErofs("id " + id);
    });
  },

  pathFor(id: string) {
    return promiseFrom(() => {
      const parsed = parseId(id);
      if (!parsed) return null;
      if (parsed.pubkey == null) return "/";
      const folderName = folderNameForPubkey(parsed.pubkey);
      if (!folderName) return null;
      return "/" + folderName + (parsed.remotePath === "/" ? "" : parsed.remotePath);
    });
  },
};

function throwErofs(sub: string): never {
  throw new YoreError(`Read-only path: ${sub}`, "EROFS");
}
import { YoreError } from "../std/errors.ts";
