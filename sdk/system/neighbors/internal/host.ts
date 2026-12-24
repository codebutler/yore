// Net-fs host. Receives `nfsReq` from peers, queries the local VFS
// under the home folder, sends `nfsResp` back. Enforces the security policy:
//
// • Only paths under one of the configured shared folders are visible.
//   The root listing returns the shared folders themselves; non-shared
//   paths are ENOENT to peers.
// • Writes are accepted only one segment deep inside a shared folder
//   (no subfolders, no overwrite), sanitized basename: ≤ MAX_BYTES in one
//   request, or ≤ MAX_FILE_BYTES in pieces (arrivals.ts).
// • Somebody who is not known (strangers.ts) sends no file over MAX_BYTES, and
//   all of them together store no more than STRANGERS_BYTES.
//
// All paths in the wire protocol are remote-relative — the host's home
// folder (`folder("home")`) is the peer-visible root. So `/Shared` over the
// wire maps to the host's shared folder (`folder("shared")`) locally.

import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  isWritablePath,
  watch as vfsWatch,
  type FileWatch,
  folder,
  appDataFolder,
  mkdir,
  openWrite,
  patch,
  readBlob,
  remove,
  storageQuotaShortfall,
} from "../../files.ts";
import { fileOperation } from "../../files/internal/files-binding.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  KIND_LIST,
  KIND_STAT,
  KIND_READ,
  KIND_BYTES,
  KIND_WRITE,
  KIND_PUT,
  KIND_THUMBNAIL,
  KIND_UNWATCH,
  MAX_BYTES,
  MAX_LABEL,
  MAX_PART_BYTES,
  PROTOCOL_VERSION,
  EVT_DEBOUNCE_MS,
} from "./protocol.ts";
import { getActions, getRoster, onPeerLeave, provenKey, whenSettled } from "./lobby.ts";
import { noteSharingRequest } from "../../sharing/internal/activity.ts";
import {
  getSharedPaths,
  getSharingEnabled,
  sharingEnabledProp,
  sharedPathsProp,
} from "../identity.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { bytesToBase64 } from "../../../std/internal/base64.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { EventCoalescer, WatchTable } from "./watch-table.ts";
import { findByPubkey, load as loadContacts } from "../../contacts.ts";
import { ThumbnailHost, type HostFile } from "./host-thumbnails.ts";
import { isInside, sharedTarget, webAddress, wordsIn } from "./remote-content.ts";
import { RequestLines } from "./request-lines.ts";
import { Arrivals } from "./arrivals.ts";
import { isKnown, StrangerRoom, type Share } from "./strangers.ts";
import { openReadSource } from "../../files/internal/open-read-source.ts";

// The peer-visible root, asked at call time (the filesystem binds later).
function home(): string {
  return folder("home");
}

// Remote-relative shared-folder paths (getSharedPaths()'s resolved set).
type SharedPaths = string[];

// The wire request as it arrives from a peer — untrusted until validated
// field-by-field below, hence the `unknown`s.
interface ReqPayload {
  reqId?: unknown;
  v?: unknown;
  path?: unknown;
  kind?: unknown;
  payload?: unknown;
}

type HostResp = { ok: true; data: unknown } | { ok: false; error: string };

// A userFS record as returned by vfs stat/list (see sdk/system/files/internal/user-fs.js's
// "Record shape" comment) — only the fields this module reads/forwards.
interface FileEntry {
  name: string;
  type: string;
  path: string;
  modifiedAt: number;
  size?: number;
  icon?: string;
  creator?: string;
  mime?: unknown;
  body?: unknown;
  target?: unknown;
}

interface SanitizedEntry {
  name: string;
  type: string;
  path: string;
  modifiedAt: number;
  size?: number;
  icon?: string;
  creator?: string;
}

/** What depends on whose computer asks. The others are answered at once. */
const BY_WHOM: ReadonlySet<unknown> = new Set([KIND_WRITE, KIND_PUT, KIND_THUMBNAIL]);

let started = false;
const thumbnails = new ThumbnailHost();
const reads = new RequestLines();
const strangers = new StrangerRoom({
  async find(id, path, size) {
    const file = await fileOperation("statById")(id);
    if (file?.path) return file.path;
    // Linux finds a file by its id only once it has seen it, and the id has the
    // number of its disk, which can be another one after a start.
    const there = await vfsStat(path);
    return there && (there.id === id || there.size === size) ? path : null;
  },
  read: async () => {
    const path = strangersList();
    return (await vfsStat(path)) ? (await readBlob(path)).text() : null;
  },
  async save(list) {
    await arrivals.restore(); // makes the folder
    await vfsWrite(strangersList(), { type: "file", body: list, versioning: false });
  },
});
const strangersList = () => `${appDataFolder("neighbors")}/strangers.json`;
const arrivals = new Arrivals(
  {
    stat: vfsStat,
    list: (path) => vfsList(path),
    readBlob,
    openWrite,
    write: vfsWrite,
    patch,
    mkdir,
    renameById: (id, to) => fileOperation("renameById")(id, to),
    remove,
    storageQuotaShortfall,
  },
  () => `${appDataFolder("neighbors")}/Arriving`,
  strangers,
);
const watches = new WatchTable();
const coalescer = new EventCoalescer(EVT_DEBOUNCE_MS, (peerId, dir, kind) => {
  // Fabric's wrappedSend catches native send rejection; coalescing stays synchronous.
  // oxlint-disable-next-line typescript/no-floating-promises
  getActions()?.sendEvt({ v: PROTOCOL_VERSION, t: "chg", dir, kind }, peerTarget(peerId));
});
let unsubVfs: FileWatch | null = null;
let unsubLeave: (() => void) | null = null;
let unsubEnabled: (() => void) | null = null;
let unsubShared: (() => void) | null = null;

/** Puts back and clears away what files on their way left when Yore ended. At
 *  the start of the desktop, whether or not there is a network then. */
export function restoreArrivals(): Promise<void> {
  return arrivals.restore();
}

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvReq(handleRequest);
  unsubVfs = vfsWatch(home(), handleLocalChange);
  unsubLeave = onPeerLeave((peerId) => {
    watches.purgePeer(peerId);
    thumbnails.forget(peerId);
    reads.forget(peerId);
    arrivals.forget(peerId);
  });
  unsubEnabled = sharingEnabledProp.on((enabled) => {
    if (enabled) return;
    clearPushState();
    reads.clear();
    arrivals.clear();
    void strangers.reset();
  });
  unsubShared = sharedPathsProp.on(() => {
    watches.clear();
  });
  started = true;
}

export function stop() {
  started = false;
  unsubVfs?.cancel();
  unsubLeave?.();
  unsubEnabled?.();
  unsubShared?.();
  unsubVfs = unsubLeave = unsubEnabled = unsubShared = null;
  clearPushState();
  thumbnails.clear();
  reads.clear();
  arrivals.clear();
  // Trystero's makeAction doesn't expose an unbind; the lobby tearing
  // down the room invalidates the handlers, so we just flip the flag.
}

async function handleRequest(input: unknown, peerId: string | typeof SELF) {
  const actions = getActions();
  if (!actions) return;
  if (!input || typeof input !== "object") return;
  const payload: ReqPayload = input;
  const reqId = payload.reqId;
  if (!reqId) return;
  const respond = (resp: HostResp) => {
    try {
      // peerId is a string for real peers; SELF for loopback (browsing
      // our own machine under /Neighbors/<me>).
      // Fabric's wrappedSend catches native send rejection; response timing stays synchronous.
      // oxlint-disable-next-line typescript/no-floating-promises
      actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId);
    } catch (e) {
      console.warn("[net-fs/host] resp send failed:", e);
    }
  };
  try {
    if (payload.v !== PROTOCOL_VERSION) {
      {
        respond({ ok: false, error: "EPROTO" });
        return;
      }
    }
    // Before anything is looked at: it can take a while, and what is shared can
    // change meanwhile. What was asked by somebody who has left is not done:
    // nothing would clear up after it.
    if (peerId !== SELF && BY_WHOM.has(payload.kind) && !(await whenSettled(peerId))) return;
    if (!(await getSharingEnabled())) {
      // Service disabled — every request is denied. We still respond so
      // the peer's UI sees a definitive error instead of timing out.
      {
        respond({ ok: false, error: "EOFFLINE" });
        return;
      }
    }
    if (typeof peerId === "string" && payload.kind !== KIND_UNWATCH) {
      const known = getRoster().find((peer) => peer.peerId === peerId);
      noteSharingRequest("files", peerId, known?.hostname ?? "", known?.pubkey ?? "");
    }
    const remotePath = normalizeRemote(payload.path);
    if (remotePath == null) {
      respond({ ok: false, error: "EINVAL" });
      return;
    }

    // Coming back by another connection, it is still them. Anybody else is only
    // this connection, and never the key that its peer id may look like.
    const key = peerId === SELF ? null : provenKey(peerId);
    const who = key ?? `peer ${peerKey(peerId)}`;
    if (payload.kind === KIND_THUMBNAIL) {
      thumbnails.ask({
        peer: peerKey(peerId),
        who,
        known: peerId === SELF || (key !== null && hasCard(key)),
        payload: payload.payload,
        file: () => readableFile(remotePath),
        respond,
      });
      return;
    }

    if (payload.kind === KIND_READ || payload.kind === KIND_BYTES) {
      const work = () =>
        payload.kind === KIND_READ ? doRead(remotePath) : doBytes(remotePath, payload.payload);
      const answer = await reads.take(who, peerKey(peerId), () => whileShared(remotePath, work));
      if (answer === "busy") respond({ ok: false, error: "EBUSY" });
      else if (answer === "ended") respond({ ok: false, error: "EOFFLINE" });
      else if (answer !== "left") respond(answer);
      return;
    }

    const shared = await getSharedPaths();

    switch (payload.kind) {
      case KIND_LIST: {
        const result = await doList(remotePath, shared);
        if (result.ok) watches.watch(peerKey(peerId), remotePath);
        {
          respond(result);
          return;
        }
      }
      case KIND_STAT: {
        respond(await doStat(remotePath, shared));
        return;
      }
      case KIND_WRITE: {
        respond(await doWrite(who, peerId, remotePath, payload.payload, shared));
        return;
      }
      case KIND_PUT: {
        respond(await doPut(who, peerId, remotePath, payload.payload));
        return;
      }
      case KIND_UNWATCH: {
        // Stop pushes for an explicitly unmounted peer share.
        watches.unwatch(peerKey(peerId), remotePath);
        respond({ ok: true, data: null });
        return;
      }
      default: {
        respond({ ok: false, error: "EINVAL" });
        return;
      }
    }
  } catch (e) {
    console.warn("[net-fs/host] handler threw:", e);
    respond({ ok: false, error: "EINTERNAL" });
  }
}

/** Whether this user keeps a card on whose key this is. */
function hasCard(key: string): boolean {
  // Read once; until it is here, nobody is.
  loadContacts().catch((error: unknown) => {
    console.warn("[net-fs/host] no address book:", error);
  });
  return findByPubkey(key) !== null;
}

/** The file at `remotePath`, if a neighbor may read it now: what is shared
 *  can change while a request waits for its turn. */
async function readableFile(
  remotePath: string,
): Promise<{ ok: true; file: HostFile } | { ok: false; error: string }> {
  if (!(await getSharingEnabled())) return { ok: false, error: "EOFFLINE" };
  const seen = await doStat(remotePath, await getSharedPaths());
  if (!seen.ok) return seen;
  const file = (await vfsStat(home() + remotePath)) as HostFile | null;
  return file ? { ok: true, file } : { ok: false, error: "ENOENT" };
}

/** What `work` comes to, if a neighbor may read what is at `remotePath` both
 *  when it begins and when it is done: a request may have waited for its
 *  turn, and a file takes a while to read. */
async function whileShared(remotePath: string, work: () => Promise<HostResp>): Promise<HostResp> {
  const refused = async (): Promise<HostResp | null> => {
    if (!(await getSharingEnabled())) return { ok: false, error: "EOFFLINE" };
    return isVisible(remotePath, await getSharedPaths()) ? null : { ok: false, error: "ENOENT" };
  };
  const before = await refused();
  if (before) return before;
  const answer = await work();
  return (await refused()) ?? answer;
}

function peerKey(peerId: string | typeof SELF) {
  return peerId === SELF ? "__self__" : peerId;
}

function peerTarget(peerId: string) {
  return peerId === "__self__" ? SELF : peerId;
}

function clearPushState() {
  watches.clear();
  coalescer.clear();
}

async function handleLocalChange(event: {
  path?: string;
  kind?: string;
  from?: string;
  to?: string;
}) {
  if (!started || !(await getSharingEnabled())) return;
  const shared = await getSharedPaths();
  const paths = event.kind === "move" ? [event.from, event.to] : [event.path];
  const root = home();
  for (const localPath of new Set(paths.filter((path): path is string => !!path))) {
    if (localPath !== root && !localPath.startsWith(root + "/")) continue;
    const remotePath = localPath.slice(root.length) || "/";
    if (!isVisible(remotePath, shared)) continue;
    const dir = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
    for (const peerId of watches.peersWatching(dir)) {
      const target = peerTarget(peerId);
      coalescer.push(peerKey(target), dir, event.kind || "change");
    }
  }
}

// Strip /.. segments, reject leading non-slash. Returns null if invalid.
function normalizeRemote(p: unknown) {
  if (typeof p !== "string") return null;
  if (!p.startsWith("/")) return null;
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    out.push(seg);
  }
  return "/" + out.join("/");
}

function toLocal(remotePath: string) {
  return remotePath === "/" ? home() : home() + remotePath;
}

// At-or-under one of the shared roots.
function isVisible(remotePath: string, shared: SharedPaths) {
  return isInside(remotePath, shared);
}

// Inside a shared root (strictly deeper than the shared folder itself).
// Returns the matching shared root, or null.
function sharedParentOf(remotePath: string, shared: SharedPaths) {
  for (const sp of shared) {
    if (remotePath.startsWith(sp + "/")) return sp;
  }
  return null;
}

function sanitizeEntry(e: FileEntry, prefixLen: number): SanitizedEntry {
  // Strip local-only fields; convert local path back to remote-relative.
  // prefixLen is home().length so paths under the home folder become /...
  const out: SanitizedEntry = {
    name: e.name,
    type: e.type,
    path: e.path.slice(prefixLen) || "/",
    modifiedAt: e.modifiedAt,
  };
  if (e.icon) out.icon = e.icon;
  if (e.creator) out.creator = e.creator;
  if (typeof e.size === "number") out.size = e.size;
  return out;
}

async function doList(remotePath: string, shared: SharedPaths): Promise<HostResp> {
  // Root: synthesize a listing from the shared roots themselves.
  if (remotePath === "/") {
    const out: SanitizedEntry[] = [];
    for (const sp of shared) {
      try {
        const s = (await vfsStat(toLocal(sp))) as FileEntry | null;
        if (s && s.type === "folder") out.push(sanitizeEntry(s, home().length));
      } catch {
        /* skip missing */
      }
    }
    return { ok: true, data: out };
  }
  if (!isVisible(remotePath, shared)) return { ok: false, error: "ENOENT" };
  let entries: FileEntry[];
  try {
    entries = (await vfsList(toLocal(remotePath))) as FileEntry[];
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  return { ok: true, data: entries.map((e) => sanitizeEntry(e, home().length)) };
}

async function doStat(remotePath: string, shared: SharedPaths): Promise<HostResp> {
  if (remotePath === "/") {
    return { ok: true, data: { name: "", type: "folder", path: "/", modifiedAt: 0 } };
  }
  if (!isVisible(remotePath, shared)) return { ok: false, error: "ENOENT" };
  let s: FileEntry | null;
  try {
    s = (await vfsStat(toLocal(remotePath))) as FileEntry | null;
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  return { ok: true, data: sanitizeEntry(s, home().length) };
}

/** What an alias or a shortcut points at, as a neighbor may know it: a web
 *  address, or a place in the shared folders. */
async function targetThere({ type, target }: FileEntry): Promise<string | null> {
  const inHome = typeof target === "string" && target.startsWith(home() + "/");
  if (!inHome) return webAddress(type, target);
  return sharedTarget({ type, target: target.slice(home().length) }, await getSharedPaths());
}

async function doRead(remotePath: string): Promise<HostResp> {
  let s: FileEntry | null;
  try {
    s = (await vfsStat(toLocal(remotePath))) as FileEntry | null;
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  // Cap body size. Doc bodies are utf-8 strings; image bodies are
  // data:image/png;base64,… strings. Either way, .length is an OK
  // approximation for the wire-size guard.
  let body = s.body;
  let words = typeof body === "string" && s.type !== "image";
  // A file kept as bytes, or one that came with Yore: words go as they are,
  // the rest as a data URL.
  if (body == null && s.type !== "folder" && !s.target) {
    const stored = await readPart(s.path, 0, MAX_BYTES, (size) => (size * 4) / 3 <= MAX_BYTES);
    if (!stored.bytes) return { ok: false, error: "ETOOBIG" };
    const mime = (typeof s.mime === "string" && s.mime) || stored.type || mimeForName(s.name);
    const text = wordsIn(stored.bytes, s.type, mime);
    if (text !== null) {
      body = text;
      words = true;
    } else body = `data:${mime};base64,${bytesToBase64(stored.bytes)}`;
  }
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }
  const target = await targetThere(s);
  return {
    ok: true,
    data: {
      ...sanitizeEntry(s, home().length),
      body: body ?? null,
      // Or words that look like a data URL would be taken for one.
      ...(words ? { text: true } : {}),
      ...(target === null ? {} : { target }),
    },
  };
}

// Part of a file, for a peer that needs no more of it (the start, which tells
// its type) or reads it as one.
async function doBytes(remotePath: string, asked: unknown): Promise<HostResp> {
  const { at, count } = (asked && typeof asked === "object" ? asked : {}) as {
    at?: unknown;
    count?: unknown;
  };
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_PART_BYTES
  )
    return { ok: false, error: "EINVAL" };
  const entry = (await vfsStat(toLocal(remotePath)).catch(() => null)) as FileEntry | null;
  if (!entry) return { ok: false, error: "ENOENT" };
  if (entry.type === "folder") return { ok: false, error: "EISDIR" };
  const { bytes, size } = await readPart(entry.path, at, count);
  const { modifiedAt } = entry;
  return { ok: true, data: { bytes: bytesToBase64(bytes ?? new Uint8Array()), size, modifiedAt } };
}

/** Up to `count` bytes of a file from `at`, and what it says of itself: it is
 *  not read whole for them. No bytes when `fits` refuses its size. */
async function readPart(
  path: string,
  at: number,
  count: number,
  fits: (size: number) => boolean = () => true,
): Promise<{ bytes: Uint8Array | null; size: number; type: string }> {
  const source = await openReadSource(path);
  const { size } = source;
  if (source instanceof Blob) {
    const part = source.slice(at, at + count);
    const bytes = fits(size) ? new Uint8Array(await part.arrayBuffer()) : null;
    return { bytes, size, type: source.type };
  }
  try {
    if (!fits(size)) return { bytes: null, size, type: "" };
    // A reader may give less than it is asked for.
    const parts: Uint8Array[] = [];
    let got = 0;
    for (const most = Math.min(count, size - at); got < most; ) {
      const part = await source.read(at + got, most - got);
      if (!part.length) break;
      parts.push(part);
      got += part.length;
    }
    return {
      bytes: new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()),
      size,
      type: "",
    };
  } finally {
    await source.close();
  }
}

/** Why a neighbor may not make a file at `remotePath`, or null. Writes are
 *  scoped to <sharedRoot>/<filename>: no subfolders, sanitized basename. */
function refusedThere(remotePath: string, shared: SharedPaths): string | null {
  const parent = sharedParentOf(remotePath, shared);
  if (!parent) return "EROFS";
  const rel = remotePath.slice(parent.length + 1);
  if (!rel || rel.includes("/")) return "EROFS";
  if (rel === ".." || rel === ".") return "EINVAL";
  if (rel.length > MAX_LABEL) return "ENAMETOOLONG";
  // Defense in depth: confirm the VFS agrees this is writable.
  return isWritablePath(toLocal(remotePath)) ? null : "EROFS";
}

function failed(what: string, error: unknown): HostResp {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  if (typeof code === "string") return { ok: false, error: code };
  console.warn(`[net-fs/host] ${what} failed:`, error);
  return { ok: false, error: "EINTERNAL" };
}

/** A piece of a file that comes in several. */
async function doPut(
  who: string,
  peerId: string | typeof SELF,
  remotePath: string,
  piece: unknown,
): Promise<HostResp> {
  // Asked again for every piece: what is shared can change in between, and who
  // is known.
  const may = async () => {
    const refused = (await getSharingEnabled())
      ? refusedThere(remotePath, await getSharedPaths())
      : "EOFFLINE";
    if (refused) throw new YoreError(refused, refused);
    return isKnown(peerId);
  };
  try {
    const target = toLocal(remotePath);
    return { ok: true, data: await arrivals.take(who, peerKey(peerId), target, piece, may) };
  } catch (error) {
    return failed("put", error);
  }
}

async function doWrite(
  who: string,
  peerId: string | typeof SELF,
  remotePath: string,
  recordPayload: unknown,
  shared: SharedPaths,
): Promise<HostResp> {
  const refused = refusedThere(remotePath, shared);
  if (refused) return { ok: false, error: refused };
  const localPath = toLocal(remotePath);

  if (!recordPayload || typeof recordPayload !== "object") {
    return { ok: false, error: "EINVAL" };
  }
  // Untrusted wire payload — narrow field-by-field rather than trusting shape.
  const rp = recordPayload as { body?: unknown; type?: unknown; creator?: unknown };
  const body = rp.body;
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }

  // No overwrite: refuse if something already exists at that path. The
  // sender can retry with a different name.
  try {
    const existing = await vfsStat(localPath);
    if (existing) return { ok: false, error: "EEXIST" };
  } catch {}

  // A peer's body is inline text; anything else is not a note it can send.
  if (body != null && typeof body !== "string") return { ok: false, error: "EINVAL" };
  for (const label of [rp.type, rp.creator])
    if (typeof label === "string" && label.length > MAX_LABEL)
      return { ok: false, error: "EINVAL" };
  const says = {
    type: typeof rp.type === "string" ? rp.type : "page",
    ...(typeof rp.creator === "string" ? { creator: rp.creator } : {}),
  };

  let share: Share | null = null;
  try {
    const bytes = new TextEncoder().encode(body ?? "").length;
    if (!(await isKnown(peerId))) share = await strangers.take(bytes);
    // An empty one may be filled in pieces: a program often makes a file first.
    const id = body
      ? (await vfsWrite(localPath, { ...says, body })).id
      : await arrivals.makeEmpty(who, localPath, says);
    if (id) await share?.kept(id, localPath, bytes);
    const { size } = await readBlob(localPath);
    return { ok: true, data: { path: remotePath, size } };
  } catch (error) {
    return failed("write", error);
  } finally {
    share?.free();
  }
}
