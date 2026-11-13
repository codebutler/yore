// The YoreNet neighbor source: peers found through the yore-netfs lobby, and
// this desktop itself while file sharing is on. Each host is a peer; its
// files go through ./client.ts. The peer host only exposes folders it shares,
// so every folder visible under `<peer>/` is a shared folder; files inside
// those folders are writable.
//
// When file sharing is on, the local machine appears in the /Neighbors root
// too (self first). Requests to our own pubkey loop back through the host via
// client.resolvePeer → SELF — same path peers take.
//
// Hosts are named by peer-names.ts (hostname, with a pubkey suffix on a
// collision). YoreNet is the first source, so those names are its /Neighbors
// segments exactly:
//   '/<hostname>'                    → that peer's shared-folder list
//   '/<hostname>/Shared/foo.md'      → remote-relative '/Shared/foo.md'
//
// Stable inode ids — survive peer hostname renames:
//   'netfs:<pubkey>:/'               → /Neighbors/<hostname>
//   'netfs:<pubkey>:<remotePath>'    → file/folder inside that peer
// ('netfs:' alone is the /Neighbors folder, sources.ts's NEIGHBORS_ROOT_ID.)

import * as client from "./client.ts";
import { getRoster } from "./lobby.ts";
import { buildNameIndex, listingPeers, type Peer } from "./peer-names.ts";
import { getIdentitySync, getSharingEnabledSync } from "../identity.ts";
import type { NeighborHost, NeighborRecord, NeighborSource } from "./sources.ts";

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

/** The folder name a YoreNet peer has under /Neighbors, or null when it is
 *  not listed. */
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

// 'netfs:<pubkey>:<remotePath>' → { host: pubkey, remote }
function parseId(id: string) {
  const rest = id.slice("netfs:".length);
  const colon = rest.indexOf(":");
  if (colon < 0) return null;
  return {
    host: rest.slice(0, colon),
    remote: rest.slice(colon + 1) || "/",
  };
}

// Shape a remote entry at its host-relative path. Strips the host-supplied
// id; we stamp our own.
type RemoteEntry = { path?: string; name?: string } & Record<string, unknown>;

function shapeRemoteEntry(remoteEntry: RemoteEntry, pubkey: string): NeighborRecord {
  const remotePath =
    remoteEntry.path && remoteEntry.path !== "/" ? remoteEntry.path : "/" + remoteEntry.name;
  return {
    ...remoteEntry,
    id: idFor(pubkey, remotePath),
    path: remotePath,
  };
}

// Lazy dial: any browse (list) of /Neighbors' root (Filer, terminal, the
// Desktop alias, …) should nudge the network online without the caller knowing
// that's a thing — see bootstrap.ts's ensureNetworkForBrowse for the
// idempotent, non-throwing dial itself. Dynamic import keeps this module
// (and the wider VFS backend graph) importable headless under bun test —
// bootstrap.ts pulls in the network/lobby/host stack, which isn't leaf-safe.
// Fire-and-forget: no await, so a slow/failed dial never blocks a listing.
// ensureNetworkForBrowse() no-ops once already online/connecting, so a
// roster change → vfsInvalidate('/Neighbors') → relist → this call again
// can't loop.
//
// Deliberately only on a root listing, never on stat: stat('/Neighbors')
// happens during ordinary UI rendering that is NOT a browse — the desktop
// resolves its Neighbors alias (resolveAlias → stat of the target) on every
// rerender, i.e. at boot — so dialing from stat would auto-dial the fabric
// on load.
function kickNetworkForBrowse() {
  import("./bootstrap.ts")
    .then((m) => m.ensureNetworkForBrowse())
    .catch((e) => console.warn("[net-fs] ensureNetworkForBrowse failed:", e));
}

// A peer whose last listing of its own folder failed: pubkey → why. A
// YoreNet peer is always usable (no session), so this is not a session
// state; it is the answer to "what happened when I opened it", reported as
// the host's "error" state so Filer shows "could not be reached" instead of
// an empty folder. The next successful listing clears it. Only the host's
// root listing sets it: a failure deeper in stays an empty folder.
const unreachable = new Map<string, string>();
const changeListeners = new Set<(host?: string) => void>();

function unreachableMessage(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "ETIMEDOUT") return "It did not answer in time.";
  if (code === "EOFFLINE") return "It is not online right now.";
  return e instanceof Error && e.message ? e.message : "It did not answer.";
}

function setUnreachable(pubkey: string, message: string | null) {
  const had = unreachable.get(pubkey) ?? null;
  if (had === message) return;
  if (message === null) unreachable.delete(pubkey);
  else unreachable.set(pubkey, message);
  for (const fn of changeListeners) fn(pubkey);
}

function hostFor(pubkey: string, name: string): NeighborHost {
  const message = unreachable.get(pubkey);
  return message === undefined
    ? { id: pubkey, name }
    : { id: pubkey, name, state: "error", message };
}

export const yoreNetSource: NeighborSource = {
  id: "yorenet",
  idPrefix: "netfs:",
  idFor,
  parseId,
  answersUnlisted: true,

  // Self (when sharing is on) first, then online peers. Synchronous: the
  // roster is always current, so lookups never wait.
  hosts(): NeighborHost[] {
    const idx = nameIndex();
    const me = getSharingEnabledSync() ? getIdentitySync() : null;
    const out: NeighborHost[] = [];
    if (me) {
      for (const [name, peer] of idx) {
        if (peer.pubkey === me.pubkey) {
          out.push(hostFor(peer.pubkey, name));
          break;
        }
      }
    }
    for (const [name, peer] of idx) {
      if (me && peer.pubkey === me.pubkey) continue;
      out.push(hostFor(peer.pubkey, name));
    }
    return out;
  },

  browse: kickNetworkForBrowse,

  // Roster changes reach /Neighbors through bootstrap.ts, which invalidates
  // it directly; the source announces only a peer becoming (un)reachable.
  onChange(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  },

  fs: {
    async list(pubkey: string, remote: string) {
      let entries: unknown[];
      try {
        entries = await client.list(pubkey, remote);
      } catch (e) {
        if (remote === "/") setUnreachable(pubkey, unreachableMessage(e));
        return [];
      }
      if (remote === "/") setUnreachable(pubkey, null);
      return entries.map((e) => shapeRemoteEntry(e as RemoteEntry, pubkey));
    },

    // For file/folder entries inside a peer: fetch with body via client.read
    // so that consumers calling vfs.read(path) get the body the same way
    // they would for a local userFS file.
    async stat(pubkey: string, remote: string) {
      let rec: unknown;
      try {
        rec = await client.read(pubkey, remote);
      } catch (e) {
        if ((e as { code?: string }).code === "ENOENT") return null;
        throw e;
      }
      if (!rec) return null;
      return shapeRemoteEntry(rec as RemoteEntry, pubkey);
    },

    async write(
      pubkey: string,
      remote: string,
      record: { type?: string; body?: unknown; creator?: unknown },
    ) {
      // The host only accepts `body` (+ optional type/creator). Strip
      // anything else to keep the wire payload predictable.
      const payload: { type: string; body: unknown; creator?: string } = {
        type: record?.type || "page",
        body: record?.body,
      };
      if (typeof record?.creator === "string") payload.creator = record.creator;
      await client.write(pubkey, remote, payload);
      // Synthesize the new entry locally — the host only echoes the path.
      return {
        id: idFor(pubkey, remote),
        name: remote.slice(remote.lastIndexOf("/") + 1),
        type: payload.type,
        path: remote,
        modifiedAt: Date.now(),
      };
    },

    // Any file path at least one segment deep inside a peer's shared folder.
    // The peer host enforces the actual per-folder policy (a non-shared
    // folder simply doesn't appear in listings, so the client can only
    // construct a writable path that IS shared). No remote mkdir, patch,
    // move or remove in v1.
    isWritablePath(remote: string) {
      return remote.split("/").filter(Boolean).length >= 2;
    },
  },
};
