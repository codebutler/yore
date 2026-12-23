// Net-fs host. Receives `nfsReq` from peers, queries the local VFS
// under the home folder, sends `nfsResp` back. Enforces the security policy:
//
// • Only paths under one of the configured shared folders are visible.
//   The root listing returns the shared folders themselves; non-shared
//   paths are ENOENT to peers.
// • Writes are accepted only one segment deep inside a shared folder
//   (no subfolders, no overwrite), sanitized basename, ≤ MAX_BYTES.
//
// All paths in the wire protocol are remote-relative — the host's home
// folder (`folder("home")`) is the peer-visible root. So `/Shared` over the
// wire maps to the host's shared folder (`folder("shared")`) locally.

import { stat as vfsStat, watch as vfsWatch, type FileWatch } from "../../files.ts";
import {
  answerFiles,
  home,
  isShared,
  isVisible,
  normalizeRemote,
  type HostResp,
  type SharedPaths,
} from "./host-files.ts";
import {
  KIND_BYTES,
  KIND_LIST,
  KIND_READ,
  KIND_STAT,
  KIND_THUMBNAIL,
  KIND_UNWATCH,
  PROTOCOL_VERSION,
  EVT_DEBOUNCE_MS,
} from "./protocol.ts";
import { findByPeerId, getActions, onPeerLeave } from "./lobby.ts";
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

// The wire request as it arrives from a peer — untrusted until validated
// field-by-field below, hence the `unknown`s.
interface ReqPayload {
  reqId?: unknown;
  v?: unknown;
  path?: unknown;
  kind?: unknown;
  payload?: unknown;
}

let started = false;
/** False where the others may only know this computer: no file is shared then,
 *  whatever is set. */
let offering = true;
const shares = async () => offering && (await getSharingEnabled());
const thumbnails = new ThumbnailHost();
const reads = new RequestLines();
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
  });
  unsubEnabled = sharingEnabledProp.on((enabled) => {
    if (!enabled) {
      clearPushState();
      reads.clear();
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

/** Shares nothing from now on: what is being read for others ends, too. */
export function withhold() {
  offering = false;
  watchShared();
  clearPushState();
  reads.clear();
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

    // Coming back by another connection, it is still them.
    const who =
      (typeof peerId === "string" ? findByPeerId(peerId)?.pubkey : null) ?? peerKey(peerId);
    if (payload.kind === KIND_THUMBNAIL) {
      thumbnails.ask({
        peer: peerKey(peerId),
        who,
        known: isKnown(who),
        payload: payload.payload,
        file: () => readableFile(remotePath),
        respond,
      });
      return;
    }

    if (payload.kind === KIND_READ || payload.kind === KIND_BYTES) {
      const answer = await reads.take(who, peerKey(peerId), () =>
        whileShared(remotePath, (shared) =>
          answerFiles(payload.kind, remotePath, payload.payload, shared),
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
    const result = await answerFiles(payload.kind, remotePath, payload.payload, shared);
    if (result?.ok && payload.kind === KIND_LIST) watches.watch(peerKey(peerId), remotePath);
    respond(result ?? { ok: false, error: "EINVAL" });
  } catch (e) {
    console.warn("[net-fs/host] handler threw:", e);
    respond({ ok: false, error: "EINTERNAL" });
  }
}

/** Whether this user keeps a card on them (or they are this computer). */
function isKnown(who: string): boolean {
  // Read once; until it is here, nobody is.
  loadContacts().catch((error: unknown) => {
    console.warn("[net-fs/host] no address book:", error);
  });
  return who === peerKey(SELF) || findByPubkey(who) !== null;
}

/** The file at `remotePath`, if a neighbor may read it now: what is shared
 *  can change while a request waits for its turn. */
async function readableFile(
  remotePath: string,
): Promise<{ ok: true; file: HostFile } | { ok: false; error: string }> {
  if (!(await shares())) return { ok: false, error: "EOFFLINE" };
  const seen = await answerFiles(KIND_STAT, remotePath, null, await getSharedPaths());
  if (!seen?.ok) return seen ?? { ok: false, error: "ENOENT" };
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
