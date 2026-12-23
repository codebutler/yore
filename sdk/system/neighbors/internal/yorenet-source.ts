import { promiseFrom } from "../../../std/promise.ts";
// The YoreNet neighbor source: peers found through the yore-netfs lobby, and
// this desktop itself while file sharing is on. Each host is a peer; its
// files go through ./client.ts. It speaks the same connect → volumes → mount
// model as every other source:
//
//   available   a peer on the roster that nobody has opened this session;
//               nothing has been sent to it
//   connect     one list of its top level (the Yore File Protocol has no
//               sign-in): its shared folders become its volumes
//   mount       one list of the share's root, which also starts the peer's
//               change pushes for it; unmount tells the peer to stop
//               (KIND_UNWATCH), and disconnect stops everything
//   error       the connect failed: it did not answer in time, is not
//               online, or refused (the reason is the host's message); or
//               the computer has not proven the key it announces, and then
//               nothing is sent to it
//
// This desktop's own entry (self) is `permanent`: always connected, its
// shared folders (read from the identity, no request) always mounted and not
// ejectable. Its files still go through the host by loopback
// (client.resolvePeer → SELF), the path a peer's requests take, which needs
// the YoreNet room up.
//
// Hosts are named by peer-names.ts (hostname, with a pubkey suffix on a
// collision). YoreNet is the first source, so those names are its /Neighbors
// segments exactly:
//   '/<hostname>'                    → that peer's shared folders (volumes)
//   '/<hostname>/Shared/foo.md'      → remote-relative '/Shared/foo.md'
// A shared folder keeps its own remote path as its volume's root, so a
// nested one ('/Documents/Work') stays at '/<hostname>/Documents/Work'.
//
// Stable inode ids — survive peer hostname renames:
//   'netfs:<pubkey>:/'               → /Neighbors/<hostname>
//   'netfs:<pubkey>:<remotePath>'    → file/folder inside that peer
// ('netfs:' alone is the /Neighbors folder, sources.ts's NEIGHBORS_ROOT_ID.)

import { YoreError } from "../../../std/errors.ts";
import { contentOf } from "../../files/internal/written-content.ts";
import {
  pour,
  writeWhole,
  type PieceWriter,
  type PieceWriterAsk,
} from "../../files/internal/piece-writer.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import * as client from "./client.ts";
import { sentBody } from "./sent-content.ts";
import { openParts } from "./remote-parts.ts";
import { getRoster, getUnproven, type UnprovenEntry } from "./lobby.ts";
import { UNPROVEN } from "../../yorenet/internal/peer-proof.ts";
import { buildNameIndex, listingPeers, type Peer } from "./peer-names.ts";
import {
  dataUrl,
  holdsWords,
  knownFields,
  sharedTarget,
  webAddress,
  withContent,
  wordsIn,
} from "./remote-content.ts";
import { MAX_FILE_BYTES, MAX_PART_BYTES, TOPIC_ROSTER_CHANGED } from "./protocol.ts";
import { getIdentitySync, getSharedPathsSync, getSharingEnabledSync } from "../identity.ts";
import { on as busOn } from "../../bus.ts";
import type {
  NeighborHost,
  NeighborReadSource,
  NeighborRecord,
  NeighborSource,
  NeighborVolume,
} from "./sources.ts";

// Peers shown under /Neighbors: remote roster, plus self when sharing is on.
function neighborPeers(): Peer[] {
  const roster = getRoster().map((p) => ({ hostname: p.hostname, pubkey: p.pubkey }));
  const id = getSharingEnabledSync() ? getIdentitySync() : null;
  const me = id ? { hostname: id.hostname, pubkey: id.pubkey } : null;
  return listingPeers(roster, me);
}

/** In key order, so that a listing does not follow who came when. */
function nameIndex() {
  return new Map(
    [...buildNameIndex(neighborPeers())].sort(([, a], [, b]) => a.pubkey.localeCompare(b.pubkey)),
  );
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

// Shape a remote entry at its host-relative path. `remoteEntry` has only the
// fields taken from what the host sent; the id is ours.
type RemoteEntry = { path?: string; name?: string; type?: string } & Record<string, unknown>;
type RemoteFolder = RemoteEntry & { path: string; name: string };

function shapeRemoteEntry(remoteEntry: RemoteEntry, pubkey: string): NeighborRecord {
  const remotePath =
    remoteEntry.path && remoteEntry.path !== "/"
      ? remoteEntry.path
      : "/" + String(remoteEntry.name);
  return {
    ...remoteEntry,
    id: idFor(pubkey, remotePath),
    path: remotePath,
  };
}

/** Where an alias or a shortcut from there leads: a web address, or a place in
 *  that neighbor's shared folders as they are found here, never one of this
 *  computer's own paths. Null for anything else, and then it does not open. */
async function targetHere(pubkey: string, rec: RemoteEntry): Promise<string | null> {
  const address = webAddress(rec.type, rec["target"]);
  if (address !== null || rec["target"] == null) return address;
  const conn = connections.get(pubkey);
  const shared = isSelf(pubkey)
    ? getSharedPathsSync()
    : conn
      ? (await loadShares(pubkey, conn)).map((folder) => folder.path)
      : [];
  const remote = sharedTarget(rec, shared);
  const name = folderNameForPubkey(pubkey);
  return remote === null || name === null ? null : `/Neighbors/${name}${remote}`;
}

/** The record with its content, where a local file's would have it. */
async function readRemote(pubkey: string, remote: string): Promise<NeighborRecord | null> {
  try {
    const rec = (await client.read(pubkey, remote)) as RemoteEntry | null;
    if (!rec) return null;
    // An older host names a file that came with Yore instead of sending it.
    if (rec["file"] != null && rec["body"] == null)
      throw new YoreError("Its computer cannot send this file. Update Yore there.", "ENOTSUP");
    const target = await targetHere(pubkey, rec);
    return shapeRemoteEntry(
      { ...withContent(rec), ...(target === null ? {} : { target }) },
      pubkey,
    );
  } catch (e) {
    const { code } = e as { code?: string };
    if (code === "ENOENT") return null;
    const long = code === "ETOOBIG" ? await readLong(pubkey, remote) : null;
    if (long) return long;
    throw e;
  }
}

/** The most a text may be: it is read whole when it opens. */
const MAX_WORDS_BYTES = 32 * 1024 * 1024;

const nameIn = (remote: string) => remote.slice(remote.lastIndexOf("/") + 1);

/** A file in parts. */
const partsOf = (pubkey: string, remote: string) =>
  openParts(remote, (at, count) => client.readPart(pubkey, remote, at, count));

/** The record of a file that is too long for one answer; null when its
 *  computer cannot give it in parts. */
async function readLong(pubkey: string, remote: string): Promise<NeighborRecord | null> {
  const rec = (await client.stat(pubkey, remote)) as RemoteEntry | null;
  const parts = rec && (await partsOf(pubkey, remote));
  if (!parts) return null;
  const known = knownFields(rec);
  const type = String(known["type"]);
  const mime = mimeForName(nameIn(remote));
  const pieces: Blob[] = [];
  await pour(parts, (bytes) => {
    pieces.push(new Blob([bytes]));
    return Promise.resolve();
  });
  const blob = new Blob(pieces, { type: mime });
  const words =
    holdsWords(type) && blob.size <= MAX_WORDS_BYTES
      ? wordsIn(new Uint8Array(await blob.arrayBuffer()), type, mime)
      : null;
  return shapeRemoteEntry({ ...known, ...(words === null ? { blob } : { body: words }) }, pubkey);
}

/** What the entry is that a write made, as far as it is known here. */
function madeEntry(pubkey: string, remote: string, type: string, size: unknown): NeighborRecord {
  return {
    id: idFor(pubkey, remote),
    name: nameIn(remote),
    type,
    path: remote,
    modifiedAt: Date.now(),
    // What the host says it has there; an older one does not.
    ...(typeof size === "number" ? { size } : {}),
  };
}

/** A new file at a neighbor, sent piece by piece; null when that computer takes
 *  files only whole. */
async function openWriter(
  pubkey: string,
  remote: string,
  { size, record }: Pick<PieceWriterAsk, "size" | "record">,
): Promise<PieceWriter | null> {
  const { type, mime, creator, text } = record;
  const kind = typeof type === "string" ? type : "file";
  const put = await client.openPut(pubkey, remote, {
    type: kind,
    size,
    ...(typeof mime === "string" ? { mime } : {}),
    ...(typeof creator === "string" ? { creator } : {}),
    ...(text === true ? { text } : {}),
  });
  if (!put) return null;
  let sent = 0;
  return {
    get size() {
      return sent;
    },
    async write(bytes) {
      await put.piece(sent, bytes);
      sent += bytes.length;
    },
    async finish() {
      return madeEntry(pubkey, remote, kind, await put.end(sent));
    },
    drop: () => put.drop(),
  };
}

/** Sends a file that does not go in one request; null when that computer takes
 *  no other. */
async function sendLong(
  pubkey: string,
  remote: string,
  content: Blob | string,
  type: string,
  record: object,
): Promise<NeighborRecord | null> {
  const picture = typeof content === "string" && type === "image" ? dataUrl(content) : null;
  const all = picture
    ? new Blob([picture.bytes], { type: picture.mime })
    : typeof content === "string"
      ? new Blob([content])
      : content;
  if (all.size > MAX_FILE_BYTES)
    throw new YoreError(
      `“${nameIn(remote)}” was not sent: a neighbor takes files of up to ${String(MAX_FILE_BYTES / 1024 ** 3)} GB`,
      "ETOOBIG",
    );
  const words =
    holdsWords(type) && all.size <= MAX_WORDS_BYTES
      ? wordsIn(new Uint8Array(await all.arrayBuffer()), type, "")
      : null;
  const { mime } = record as { mime?: unknown };
  const writer = await openWriter(pubkey, remote, {
    size: all.size,
    record: {
      ...record,
      type,
      // Words that begin so would be read as a data URL there.
      text: words !== null && !words.startsWith("data:"),
      mime: typeof mime === "string" ? mime : all.type || mimeForName(nameIn(remote)),
    },
  });
  return writer && ((await writeWhole(writer, all)) as NeighborRecord);
}

// Lazy dial: any browse (list) of /Neighbors' root (Filer, terminal, the
// Desktop alias, …) should nudge the YoreNet fabric online without the
// caller knowing that's a thing — see bootstrap.ts's ensureNetworkForBrowse
// for the idempotent, non-throwing dial itself. It contacts no peer. Dynamic
// import keeps this module (and the wider VFS backend graph) importable
// headless under bun test — bootstrap.ts pulls in the network/lobby/host
// stack, which isn't leaf-safe. Fire-and-forget: no await, so a slow/failed
// dial never blocks a listing. ensureNetworkForBrowse() no-ops once already
// online/connecting, so a roster change → vfsInvalidate('/Neighbors') →
// relist → this call again can't loop.
//
// Deliberately only on a root listing, never on stat: stat('/Neighbors')
// happens during ordinary UI rendering that is NOT a browse — the desktop
// resolves its Neighbors alias (resolveAlias → stat of the target) on every
// rerender, i.e. at boot — so dialing from stat would auto-dial the fabric
// on load.
function kickNetworkForBrowse() {
  import("./bootstrap.ts")
    .then((m) => {
      m.ensureNetworkForBrowse();
    })
    .catch((e: unknown) => {
      console.warn("[net-fs] ensureNetworkForBrowse failed:", e);
    });
}

// What this desktop has open on each peer this session: its shared folders
// (from the connect's listing; null once the peer said they changed, asked
// again on the next volumes()) and the roots mounted. A peer that leaves the
// roster leaves this map; when it comes back it is "available" again.
interface Connection {
  shares: RemoteFolder[] | null;
  mounted: Set<string>;
}
const connections = new Map<string, Connection>();
// A peer whose last connect failed: pubkey → why. Cleared by a connect that
// works, or when the peer leaves the roster.
const unreachable = new Map<string, string>();
const changeListeners = new Set<(host?: string) => void>();

function unreachableMessage(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "ETIMEDOUT") return "It did not answer in time.";
  if (code === "EOFFLINE") return "It is not online right now.";
  if (code === "EPROTO") return "It runs a version of Yore this one cannot talk to.";
  return e instanceof Error && e.message ? e.message : "It did not answer.";
}

function notify(pubkey?: string) {
  for (const fn of changeListeners) fn(pubkey);
}

/** A computer whose key is only its word: listed with the reason, never used. */
function unprovenHost(peer: UnprovenEntry): NeighborHost {
  const { label, reason } = UNPROVEN[peer.standing];
  return {
    id: peer.pubkey,
    name: peer.hostname,
    state: "error",
    headline: `${peer.hostname}: ${label}`,
    message: reason,
  };
}

function isSelf(pubkey: string): boolean {
  return getSharingEnabledSync() && getIdentitySync()?.pubkey === pubkey;
}

function hostFor(pubkey: string, name: string): NeighborHost {
  if (isSelf(pubkey)) return { id: pubkey, name, state: "connected", permanent: true };
  if (connections.has(pubkey)) return { id: pubkey, name, state: "connected" };
  const message = unreachable.get(pubkey);
  return message === undefined
    ? { id: pubkey, name, state: "available" }
    : { id: pubkey, name, state: "error", message };
}

// A shared folder as a volume: its remote path is its id and its root.
function shareVolume(path: string, name: string, mounted: boolean): NeighborVolume {
  return { id: path, name, root: path, mounted };
}

function selfVolumes(): NeighborVolume[] {
  return getSharedPathsSync().map((p) => shareVolume(p, p.slice(p.lastIndexOf("/") + 1), true));
}

function isFolder(e: unknown): e is RemoteFolder {
  const r = e as RemoteEntry | null;
  return !!r && r.type === "folder" && typeof r.path === "string" && typeof r.name === "string";
}

// Peers that left the roster: their connections and errors go with them, so
// the composite drops their volumes (with its one notice) and a peer that
// comes back starts over as "available". Nothing is sent: they are gone.
function pruneGone() {
  const listed = new Set(getRoster().map((p) => p.pubkey));
  for (const pubkey of new Set([...connections.keys(), ...unreachable.keys()])) {
    if (listed.has(pubkey)) continue;
    connections.delete(pubkey);
    unreachable.delete(pubkey);
    client.evictForPubkey(pubkey);
    notify(pubkey);
  }
}

// A connected peer's share list changed (it pushed an event for "/"): ask
// it again on the next volumes().
function shareListChanged(pubkey: string) {
  const conn = connections.get(pubkey);
  if (!conn) return;
  conn.shares = null;
  notify(pubkey);
}

async function loadShares(pubkey: string, conn: Connection): Promise<RemoteFolder[]> {
  if (conn.shares) return conn.shares;
  const shares = (await client.list(pubkey, "/")).filter(isFolder);
  conn.shares = shares;
  // A share that went away is no longer mounted.
  for (const root of conn.mounted) {
    if (!shares.some((e) => e.path === root)) {
      conn.mounted.delete(root);
      void client.watchClose(pubkey, root);
    }
  }
  return shares;
}

export const yoreNetSource: NeighborSource = {
  id: "yorenet",
  idPrefix: "netfs:",
  idFor,
  parseId,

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
    for (const peer of getUnproven()) {
      if (peer.pubkey !== me?.pubkey) out.push(unprovenHost(peer));
    }
    return out;
  },

  browse: kickNetworkForBrowse,

  // Roster changes reach /Neighbors through bootstrap.ts, which invalidates
  // it; the source also forgets what it had open on a peer that left, and
  // announces a peer's share list changing.
  onChange(listener) {
    changeListeners.add(listener);
    const offRoster = busOn(TOPIC_ROSTER_CHANGED, pruneGone);
    const offShares = client.onShareListChange(shareListChanged);
    return () => {
      changeListeners.delete(listener);
      offRoster();
      offShares();
    };
  },

  // The first request a peer gets: its top-level listing, which is its
  // shared folders. It also starts the peer's pushes for that list.
  async connect(pubkey: string) {
    if (isSelf(pubkey)) return { ok: true };
    const unproven = getUnproven().find((peer) => peer.pubkey === pubkey);
    if (unproven) return { error: UNPROVEN[unproven.standing].reason };
    let entries: unknown[];
    try {
      entries = await client.list(pubkey, "/");
    } catch (e) {
      const message = unreachableMessage(e);
      unreachable.set(pubkey, message);
      return { error: message };
    }
    unreachable.delete(pubkey);
    client.watchOpen(pubkey, "/");
    connections.set(pubkey, { shares: entries.filter(isFolder), mounted: new Set() });
    return { ok: true };
  },

  disconnect(pubkey: string) {
    return promiseFrom(() => {
      if (isSelf(pubkey) || !connections.has(pubkey)) return;
      connections.delete(pubkey);
      // Best effort and not awaited: a peer that stopped answering must not
      // hold an Eject or a Disconnect for the request's timeout.
      void client.watchClose(pubkey, "/");
      client.evictForPubkey(pubkey);
    });
  },

  // From the connect's listing (no request), or asked again once the peer
  // said its share list changed.
  async volumes(pubkey: string) {
    if (isSelf(pubkey)) return selfVolumes();
    const conn = connections.get(pubkey);
    if (!conn) return [];
    const shares = await loadShares(pubkey, conn);
    return shares.map((e) => shareVolume(e.path, e.name, conn.mounted.has(e.path)));
  },

  // One listing of the share's root: proves it is still shared, warms the
  // listing cache Filer reads next, and starts the peer's pushes for it.
  async mountVolume(pubkey: string, root: string) {
    if (isSelf(pubkey)) return { ok: true };
    const conn = connections.get(pubkey);
    if (!conn) return { error: "It is not connected." };
    try {
      await client.list(pubkey, root);
    } catch (e) {
      return { error: unreachableMessage(e) };
    }
    conn.mounted.add(root);
    client.watchOpen(pubkey, root);
    return { ok: true };
  },

  unmountVolume(pubkey: string, root: string) {
    return promiseFrom(() => {
      if (isSelf(pubkey)) return;
      const conn = connections.get(pubkey);
      if (!conn?.mounted.delete(root)) return;
      void client.watchClose(pubkey, root);
    });
  },

  fs: {
    async list(pubkey: string, remote: string) {
      const entries = await client.list(pubkey, remote);
      return entries
        .map((e) => knownFields(e as RemoteEntry))
        .filter((e) => e["name"] !== undefined)
        .map((e) => shapeRemoteEntry(e, pubkey));
    },

    // Looking a file up does not fetch it. What an alias or a shortcut points
    // at, only a read of it says.
    async stat(pubkey: string, remote: string) {
      const rec = (await client.stat(pubkey, remote)) as RemoteEntry | null;
      if (rec?.type === "alias" || rec?.type === "shortcut") return readRemote(pubkey, remote);
      return rec && shapeRemoteEntry(knownFields(rec), pubkey);
    },

    read: readRemote,

    // Null from a neighbor that predates parts of files: the file is not read
    // whole for this, and its type is what its name says.
    async readHead(pubkey, remote, count) {
      const head = await client.readPart(pubkey, remote, 0, Math.min(count, MAX_PART_BYTES));
      return head && head.bytes.length <= count ? head.bytes : null;
    },

    async openReadSource(pubkey, remote): Promise<NeighborReadSource> {
      const parts = await partsOf(pubkey, remote);
      if (parts) return parts;
      // An older host: the file whole, as `read` has it.
      const content = contentOf((await readRemote(pubkey, remote)) ?? {});
      if (content === null) throw new YoreError(`No such file: ${remote}`, "ENOENT");
      const blob = typeof content === "string" ? new Blob([content]) : content;
      return {
        size: blob.size,
        read: async (offset, length) =>
          new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
        close: () => Promise.resolve(),
      };
    },

    thumbnail: (pubkey, remote, ask) => client.thumbnail(pubkey, remote, ask),

    // The host takes new files: a small one in one request, any other in
    // pieces.
    writesOnce: true,

    openWriter,

    async write(
      pubkey: string,
      remote: string,
      record: { type?: string; body?: unknown; creator?: unknown },
    ) {
      // The host only accepts `body` (+ optional type/creator). Strip
      // anything else to keep the wire payload predictable.
      const type = record.type || "page";
      const content = contentOf(record);
      if (content === null) throw new YoreError(`${remote} has no content to send`, "EINVAL");
      let body: string;
      try {
        body = await sentBody(content, type, nameIn(remote));
      } catch (refused) {
        // Too long for one request, or not text: in pieces, where that
        // computer takes them.
        const made = await sendLong(pubkey, remote, content, type, record);
        if (made) return made;
        throw refused;
      }
      const payload: { type: string; body: string; creator?: string } = { type, body };
      if (typeof record.creator === "string") payload.creator = record.creator;
      const answer = await client.write(pubkey, remote, payload);
      return madeEntry(pubkey, remote, type, (answer as { size?: unknown } | null)?.size);
    },

    // A file directly inside a shared folder (the composite has already
    // checked that it is mounted): the host takes new files there and
    // nowhere else, and enforces it. No remote mkdir, patch, move or remove
    // in v1.
    isWritablePath(remote: string, pubkey: string) {
      const parent = remote.slice(0, remote.lastIndexOf("/"));
      if (isSelf(pubkey)) return getSharedPathsSync().includes(parent);
      return !!connections.get(pubkey)?.shares?.some((e) => e.path === parent);
    },
  },
};
