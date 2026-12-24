// Net-fs bootstrap. Called once at desktop init; wires the lobby up to
// the network state machine in js/network.js. Joins the yore-netfs room
// whenever the network is online; tears down cleanly when it isn't.
//
// Does NOT auto-dial. The user opens the network via Buzz / the
// network tray icon / or (the inviting path) by entering /Neighbors in
// Filer — see ensureNetworkForBrowse() below for the lazy-dial helper
// that the netFS backend can call when /Neighbors is first navigated.

import { getState, ensureOnline, networkState } from "../../yorenet.ts";
import { patch, remove, stat, uniqueName } from "../../files.ts";
import { invalidate as vfsInvalidate } from "../../files/internal/changes.ts";
import { fileOperation } from "../../files/internal/files-binding.ts";
import { endCopies } from "../../files/internal/unfinished-copies.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import {
  getIdentity,
  getSharingEnabled,
  getSharingEnabledSync,
  setSharingEnabled,
  sharingEnabledProp,
  tellOfStoppedShares,
} from "../identity.ts";
import { stoppedShareWords } from "../../sharing/internal/reserved.ts";
import { notify } from "../../notify.ts";
import { on as busOn } from "../../bus.ts";
import * as lobby from "./lobby.ts";
import { TOPIC_ROSTER_CHANGED } from "./lobby.ts";
import * as host from "./host.ts";
import * as client from "./client.ts";
import * as overlay from "./overlay.ts";

let booted = false;
let _unsubLobby: (() => unknown) | null = null;
let _unsubNetwork: (() => unknown) | null = null;
let _unsubEnabled: (() => unknown) | null = null;
let _unsubStopped: (() => unknown) | null = null;
let pendingEnsure: Promise<void> | null = null;

// ── Lobby lifetime = a reason set, not the Sharing switch (plan L7) ─────────
// The lobby (presence/transport) must be up whenever ANY of these needs it:
//   "sharing"  — the file-sharing master switch is on (peers browse us);
//   "overlay"  — YoreNet is online.  Node reachability is automatic; this is
//                intentionally independent of file sharing and VM reach policy.
// The Sharing switch keeps gating ONLY file access: host.ts refuses every
// nfsReq with EOFFLINE while sharing is disabled, lobby up or not.
const lobbyReasons = new Set<string>();

function syncReason(reason: string, wanted: boolean) {
  const had = lobbyReasons.has(reason);
  if (wanted === had) return;
  if (wanted) lobbyReasons.add(reason);
  else lobbyReasons.delete(reason);
  recomputeLobby();
}

function recomputeLobby() {
  const shouldRun = lobbyReasons.size > 0 && getState() === "online";
  if (shouldRun && !lobby.isStarted()) {
    startLobby().catch((e: unknown) => {
      console.warn("[net-fs] start lobby failed:", e);
    });
  } else if (!shouldRun && lobby.isStarted()) {
    stopLobby();
  }
}

/** Ensure the packet overlay's room is available for a future retry. */
export function ensureOverlayTransport() {
  syncReason("overlay", true);
}

// "Service active" = the user has the master switch on AND the network
// is up so peers could actually reach us. The lobby's started/stopped
// state is implementation detail — the user's toggle is the source of
// truth, so flipping the checkbox makes the row appear/disappear in
// Task Manager regardless of whether the lobby teardown has settled.
function isSharingActive() {
  return getSharingEnabledSync() && getState() === "online";
}

/** Tells the desktop's list of services (Task Manager) that this one began or
 *  ended, where there is a desktop. */
let servicesChanged = () => {};

/** Runs neighbors as a service of the desktop. */
export async function start() {
  if (booted) return;
  registerService("sharing", {
    label: "Sharing",
    isActive: isSharingActive,
    quit: () => setSharingEnabled(false),
  });
  servicesChanged = notifyServicesChanged;
  // Copying to a neighbor is the desktop's work: only it knows which copies
  // are still under way.
  endCopies({
    stat,
    remove,
    patch,
    uniqueName,
    renameById: (id, to) => fileOperation("renameById")(id, to),
  }).catch((e: unknown) => {
    console.warn("[net-fs] unfinished copies were not cleared away:", e);
  });
  await startNeighbors();
  _unsubStopped = tellOfStoppedShares((path) => {
    const { title, text } = stoppedShareWords(path);
    notify(text, { title, timeout: 0 });
  });
}

let files = true;

/** The same with no desktop around it: a service of the computer's own. Without
 *  `files` the others know this computer by its name, and it shares nothing. */
export async function startNeighbors(options: { files: boolean } = { files: true }) {
  if (booted) return;
  booted = true;
  files = options.files;
  // Warm the machine identity so self-listing under /Neighbors and
  // client.resolvePeer → SELF work before the first announce.
  await getIdentity().catch((e: unknown) => {
    console.warn("[net-fs] identity load failed:", e);
  });

  // Where another process takes the files, they are its own.
  if (files)
    host.restoreArrivals().catch((e: unknown) => {
      console.warn("[net-fs] unfinished files were not cleared away:", e);
    });

  // Re-render /Neighbors whenever the host roster changes.
  _unsubLobby = busOn(TOPIC_ROSTER_CHANGED, () => {
    vfsInvalidate("/Neighbors");
  });

  // React to network up / down. property.on fires immediately with the
  // current value, so guard the bootstrap path against that initial call
  // (prev is undefined on the first fire).
  _unsubNetwork = networkState.on((next: string, prev: string | undefined) => {
    if (prev === undefined) return;
    if (next !== prev) syncReason("overlay", next === "online");
  });

  syncReason("overlay", getState() === "online");

  // React to the user enabling/disabling the service. When toggled on
  // while the network is up, bring the lobby back. When toggled off,
  // tear it down so peers immediately stop seeing us. Either way fire
  // notifyServicesChanged so Task Manager refreshes the row right away
  // (don't wait for the lobby teardown microtask chain — the user-facing
  // toggle is already the source of truth for isSharingActive).
  // Also invalidate /Neighbors so the self folder appears/disappears with
  // the toggle (roster-changed alone won't fire for that).
  _unsubEnabled = sharingEnabledProp.on((enabled: boolean, prev: boolean | undefined) => {
    // property.on fires immediately with current value; skip the boot
    // call so we don't tear/build the lobby before the seed below.
    if (prev === undefined) return;
    servicesChanged();
    vfsInvalidate("/Neighbors");
    // The toggle only adds/removes the "sharing" REASON — the lobby stays up
    // while YoreNet's packet overlay remains online; file access itself
    // is refused by host.ts while sharing is off.
    syncReason("sharing", enabled);
  });

  syncReason("sharing", await getSharingEnabled());
  if (getState() !== "online" || !lobby.isStarted()) {
    // Sharing may still be on while offline — show the self folder now
    // that identity is warm (opening it dials via ensureNetworkForBrowse).
    vfsInvalidate("/Neighbors");
  }
}

/** The others know this computer by its name still, and get nothing of it. */
export function withholdFiles() {
  files = false;
  host.withhold();
}

async function startLobby() {
  try {
    await lobby.start();
    host.start({ files });
    client.start();
    overlay.start();
    // Roster may already have entries (peers' hellos arrive between
    // joinRoom and our first listener firing) — kick a re-render.
    vfsInvalidate("/Neighbors");
    servicesChanged();
  } catch (e) {
    console.error("[net-fs] bootstrap failed:", e);
  }
}

function stopLobby() {
  try {
    overlay.stop();
  } catch {}
  try {
    client.stop();
  } catch {}
  try {
    host.stop();
  } catch {}
  try {
    lobby.stop();
  } catch {}
  vfsInvalidate("/Neighbors");
  servicesChanged();
}

/** Undoes start() when the desktop session ends: subscriptions dropped, the
 *  lobby (and its presence heartbeat) stopped, so nothing announces into a
 *  finished session and the next session starts it again. */
export function stop() {
  if (!booted) return;
  booted = false;
  for (const off of [_unsubLobby, _unsubNetwork, _unsubEnabled, _unsubStopped]) off?.();
  _unsubLobby = _unsubNetwork = _unsubEnabled = _unsubStopped = null;
  lobbyReasons.clear();
  if (lobby.isStarted()) stopLobby();
  servicesChanged = () => {};
}

// Lazy dial helper. The netFS backend calls this from `list('/')` (a real
// browse) so navigating into /Neighbors triggers the network connect
// modal when offline. Deliberately NOT from `stat('/')` — that fires during
// ordinary rendering (desktop alias resolution) and would auto-dial at boot. Idempotent and non-throwing — failures surface as
// an empty /Neighbors listing, which is the right UX.
export function ensureNetworkForBrowse() {
  const state = getState();
  if (state === "online" || state === "connecting") return;
  if (pendingEnsure) return;
  pendingEnsure = ensureOnline()
    .catch(() => {
      /* user cancelled or dial failed */
    })
    .finally(() => {
      pendingEnsure = null;
    });
}

// Browsing /Neighbors is a read action; clients dial peers even when their
// own sharing toggle is off. That switch only governs whether *peers*
// can see *us*.
