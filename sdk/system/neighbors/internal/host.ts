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

import { watch as vfsWatch, type FileWatch } from "../../files.ts";
import { answerFiles, home, isVisible, normalizeRemote, type HostResp } from "./host-files.ts";
import { KIND_LIST, KIND_UNWATCH, PROTOCOL_VERSION, EVT_DEBOUNCE_MS } from "./protocol.ts";
import { getActions, getRoster, onPeerLeave } from "./lobby.ts";
import { noteSharingRequest } from "../../sharing/internal/activity.ts";
import {
  getSharedPaths,
  getSharingEnabled,
  sharingEnabledProp,
  sharedPathsProp,
} from "../identity.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { EventCoalescer, WatchTable } from "./watch-table.ts";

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
    started && sharingEnabledProp.get()
      ? sharedPathsProp.get().map((path) => vfsWatch(home() + path, handleLocalChange))
      : [];
}

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvReq(handleRequest);
  unsubLeave = onPeerLeave((peerId) => {
    watches.purgePeer(peerId);
  });
  unsubEnabled = sharingEnabledProp.on((enabled) => {
    if (!enabled) clearPushState();
    watchShared();
  });
  unsubShared = sharedPathsProp.on(() => {
    watches.clear();
    watchShared();
  });
  started = true;
  watchShared();
}

export function stop() {
  started = false;
  watchShared();
  unsubLeave?.();
  unsubEnabled?.();
  unsubShared?.();
  unsubLeave = unsubEnabled = unsubShared = null;
  clearPushState();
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
