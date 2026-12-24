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
  appDataFolder,
  list as vfsList,
  mkdir,
  move as vfsMove,
  openWrite,
  patch,
  readBlob,
  remove,
  stat as vfsStat,
  storageQuotaShortfall,
  watch as vfsWatch,
  write as vfsWrite,
  type FileEntry,
  type FileWatch,
} from "../../files.ts";
import { fileOperation } from "../../files/internal/files-binding.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  answerFiles,
  doStat,
  failed,
  home,
  isShared,
  isVisible,
  normalizeRemote,
  refusedThere,
  toLocal,
  type HostResp,
  type Sender,
  type SharedPaths,
} from "./host-files.ts";
import {
  KIND_BYTES,
  KIND_LIST,
  KIND_PUT,
  KIND_READ,
  KIND_THUMBNAIL,
  KIND_UNWATCH,
  KIND_WRITE,
  PROTOCOL_VERSION,
  EVT_DEBOUNCE_MS,
} from "./protocol.ts";
import { findByPeerId, getActions, onPeerLeave, provenKey, whenSettled } from "./lobby.ts";
import { noteSharingRequest } from "../../sharing/internal/activity.ts";
import {
  getSharedPaths,
  getSharingEnabled,
  sharingEnabledProp,
  sharedPathsProp,
} from "../identity.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { EventCoalescer, WatchTable } from "./watch-table.ts";
import { findByPubkey, load as loadContacts } from "../../contacts.ts";
import { ThumbnailHost, type HostFile } from "./host-thumbnails.ts";
import { RequestLines } from "./request-lines.ts";
import { Arrivals } from "./arrivals.ts";
import { isKnown, StrangerRoom } from "./strangers.ts";

// The wire request as it arrives from a peer — untrusted until validated
// field-by-field below, hence the `unknown`s.
interface ReqPayload {
  reqId?: unknown;
  v?: unknown;
  path?: unknown;
  kind?: unknown;
  payload?: unknown;
}

/** What depends on whose computer asks. The others are answered at once. */
const BY_WHOM: ReadonlySet<unknown> = new Set([KIND_WRITE, KIND_PUT, KIND_THUMBNAIL]);

/** Runs `work`, which saves the file at `path` for a neighbor. */
type WhileSaving = <T>(path: string, work: () => Promise<T>) => Promise<T>;
const unheard: WhileSaving = (_path, work) => work();
let whileSaving = unheard;
/** Has all that saves a neighbor's file run by `run`, so that others hear of it. */
export function useWhileSaving(run: WhileSaving): () => void {
  whileSaving = run;
  return () => {
    if (whileSaving === run) whileSaving = unheard;
  };
}

let started = false;
/** False where the others may only know this computer: no file is shared then,
 *  whatever is set. */
let offering = true;
const shares = async () => offering && (await getSharingEnabled());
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
    renameById: moveById,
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
/** The shared folders' watches: a home folder on a real disk is far too much
 *  to watch whole. */
let folderWatches: FileWatch[] = [];
let unsubLeave: (() => void) | null = null;
let unsubEnabled: (() => void) | null = null;
let unsubShared: (() => void) | null = null;

/** Moves a file to where it belongs, also when the computer has the shared
 *  folder on another drive than Yore's own. */
async function moveById(
  id: string,
  to: { parentId: string; name: string; overwrite: boolean },
): Promise<FileEntry> {
  try {
    return await fileOperation("renameById")(id, to);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "EXDEV") throw error;
    const statById = fileOperation("statById");
    const [file, folder] = [await statById(id), await statById(to.parentId)];
    if (!file?.path || !folder?.path) throw error;
    const { overwrite } = to;
    return vfsMove(file.path, `${folder.path}/${to.name}`, { overwrite, acrossVolumes: true });
  }
}

/** Puts back and clears away what files on their way left when Yore ended. At
 *  the start, whether or not there is a network then. */
export function restoreArrivals(): Promise<void> {
  return arrivals.restore();
}

function watchShared() {
  for (const watch of folderWatches) watch.cancel();
  folderWatches =
    started && offering && sharingEnabledProp.get()
      ? sharedPathsProp.get().map((path) => vfsWatch(home() + path, handleLocalChange))
      : [];
}

export function start(options: { files: boolean } = { files: true }) {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  offering = options.files;
  actions.recvReq(handleRequest);
  unsubLeave = onPeerLeave((peerId) => {
    watches.purgePeer(peerId);
    thumbnails.forget(peerId);
    reads.forget(peerId);
    arrivals.forget(peerId);
  });
  unsubEnabled = sharingEnabledProp.on((enabled) => {
    if (!enabled) {
      clearPushState();
      reads.clear();
      arrivals.clear();
      void strangers.reset();
    }
    watchShared();
  });
  unsubShared = sharedPathsProp.on(() => {
    watches.clear();
    watchShared();
  });
  started = true;
  watchShared();
}

/** Shares nothing from now on: what others are reading or sending ends, too. */
export function withhold() {
  offering = false;
  watchShared();
  clearPushState();
  reads.clear();
  arrivals.clear();
}

export function stop() {
  started = false;
  watchShared();
  unsubLeave?.();
  unsubEnabled?.();
  unsubShared?.();
  unsubLeave = unsubEnabled = unsubShared = null;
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
    if (!(await shares())) {
      // Service disabled — every request is denied. We still respond so
      // the peer's UI sees a definitive error instead of timing out.
      {
        respond({ ok: false, error: "EOFFLINE" });
        return;
      }
    }
    if (typeof peerId === "string" && payload.kind !== KIND_UNWATCH) {
      const known = findByPeerId(peerId);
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

    const from: Sender = {
      room: async (bytes) => ((await isKnown(peerId)) ? null : strangers.take(bytes)),
      makeEmpty: (localPath, file) => arrivals.makeEmpty(who, localPath, file),
    };
    if (payload.kind === KIND_READ || payload.kind === KIND_BYTES) {
      const answer = await reads.take(who, peerKey(peerId), () =>
        whileShared(remotePath, (shared) =>
          answerFiles(payload.kind, remotePath, payload.payload, shared, from),
        ),
      );
      if (answer === "busy") respond({ ok: false, error: "EBUSY" });
      else if (answer === "ended") respond({ ok: false, error: "EOFFLINE" });
      else if (answer !== "left") respond(answer);
      return;
    }

    const shared = await getSharedPaths();

    if (payload.kind === KIND_UNWATCH) {
      // Stop pushes for an explicitly unmounted peer share.
      watches.unwatch(peerKey(peerId), remotePath);
      respond({ ok: true, data: null });
      return;
    }
    if (payload.kind === KIND_PUT) {
      respond(await doPut(who, peerId, remotePath, payload.payload));
      return;
    }
    const answer = () => answerFiles(payload.kind, remotePath, payload.payload, shared, from);
    const result = await (payload.kind === KIND_WRITE ? whileSaving(remotePath, answer) : answer());
    if (result?.ok && payload.kind === KIND_LIST) watches.watch(peerKey(peerId), remotePath);
    respond(result ?? { ok: false, error: "EINVAL" });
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
    const refused = (await shares())
      ? await refusedThere(remotePath, await getSharedPaths())
      : "EOFFLINE";
    if (refused) throw new YoreError(refused, refused);
    return isKnown(peerId);
  };
  try {
    const target = toLocal(remotePath);
    const data = await whileSaving(target, () =>
      arrivals.take(who, peerKey(peerId), target, piece, may),
    );
    return { ok: true, data };
  } catch (error) {
    return failed("put", error);
  }
}

/** The file at `remotePath`, if a neighbor may read it now: what is shared
 *  can change while a request waits for its turn. */
async function readableFile(
  remotePath: string,
): Promise<{ ok: true; file: HostFile } | { ok: false; error: string }> {
  if (!(await shares())) return { ok: false, error: "EOFFLINE" };
  const seen = await doStat(remotePath, await getSharedPaths());
  if (!seen.ok) return seen;
  const file = (await vfsStat(home() + remotePath)) as HostFile | null;
  return file ? { ok: true, file } : { ok: false, error: "ENOENT" };
}

/** What `work` comes to, if a neighbor may read what is at `remotePath` both
 *  when it begins and when it is done: a request may have waited for its
 *  turn, and a file takes a while to read. */
async function whileShared(
  remotePath: string,
  work: (shared: SharedPaths) => Promise<HostResp | null>,
): Promise<HostResp> {
  if (!(await shares())) return { ok: false, error: "EOFFLINE" };
  // It looks itself whether the file is shared before it reads it.
  const answer = await work(await getSharedPaths());
  if (!answer?.ok) return answer ?? { ok: false, error: "EINVAL" };
  if (!(await shares())) return { ok: false, error: "EOFFLINE" };
  return (await isShared(remotePath, await getSharedPaths()))
    ? answer
    : { ok: false, error: "ENOENT" };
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
  if (!started || !(await shares())) return;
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
