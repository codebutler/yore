// Net-fs bootstrap. Called once at desktop init; wires the lobby up to
// the network state machine in js/network.js. Joins the yore-netfs room
// whenever the network is online; tears down cleanly when it isn't.
//
// Does NOT auto-dial. The user opens the network via Buzz / the
// network tray icon / or (the inviting path) by entering /Neighbors in
// Filer — see ensureNetworkForBrowse() below for the lazy-dial helper
// that the netFS backend can call when /Neighbors is first navigated.

import { getState, ensureOnline, networkState } from "../network/index.ts";
import { invalidate } from "../vfs/index.ts";

// invalidate()'s `extra` event arg is optional at runtime (every field of
// VfsEvent is optional); local view until vfs/index.ts marks the param
// itself optional.
const vfsInvalidate = invalidate as (path: string, extra?: { kind?: string }) => void;
import { registerService, notifyServicesChanged } from "../app-registry.ts";
import {
  getIdentity,
  getSharingEnabled,
  getSharingEnabledSync,
  setSharingEnabled,
  sharingEnabledProp,
} from "./identity.ts";
import { on as busOn } from "../bus.ts";
import * as lobby from "./lobby.ts";
import { TOPIC_ROSTER_CHANGED } from "./lobby.ts";
import * as host from "./host.ts";
import * as client from "./client.ts";
import * as guestConnect from "./guest-connect.ts";
import { hasAnyReachable, TOPIC_REACH_CHANGED } from "../vnet/reach-policy.ts";

let booted = false;
let _unsubLobby = null;
let _unsubNetwork = null;
let _unsubEnabled = null;
let _unsubReach = null;
let pendingEnsure: Promise<void> | null = null;

// ── Lobby lifetime = a reason set, not the Sharing switch (plan L7) ─────────
// The lobby (presence/transport) must be up whenever ANY of these needs it:
//   "sharing"  — the file-sharing master switch is on (peers browse us);
//   "reach"    — at least one VM's reachability toggle is on (peers' guests
//                may dial ours → we must be resolvable + serving);
//   "connect"  — an outbound keyed-LAN connect / remote VM-name resolve was
//                attempted this session (held for the rest of the session —
//                releasing on idle would flap the roster under retries).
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
    startLobby().catch((e) => console.warn("[net-fs] start lobby failed:", e));
  } else if (!shouldRun && lobby.isStarted()) {
    stopLobby();
  }
}

/**
 * Transport needed for cross-pc guest connectivity (called by the keyed-LAN
 * divert / remote VM-name resolution). Latches the "connect" reason and (if
 * online) brings the lobby up so a RETRY of the failed connect can succeed.
 */
export function ensureGuestConnectTransport() {
  syncReason("connect", true);
}

// "Service active" = the user has the master switch on AND the network
// is up so peers could actually reach us. The lobby's started/stopped
// state is implementation detail — the user's toggle is the source of
// truth, so flipping the checkbox makes the row appear/disappear in
// Task Manager regardless of whether the lobby teardown has settled.
function isSharingActive() {
  return getSharingEnabledSync() && getState() === "online";
}

export async function start() {
  if (booted) return;
  booted = true;

  // Warm the machine identity so self-listing under /Neighbors and
  // client.resolvePeer → SELF work before the first announce.
  await getIdentity().catch((e) => console.warn("[net-fs] identity load failed:", e));

  registerService("sharing", {
    label: "Sharing",
    isActive: isSharingActive,
    quit: () => setSharingEnabled(false),
  });

  // Re-render /Neighbors whenever the host roster changes.
  _unsubLobby = busOn(TOPIC_ROSTER_CHANGED, () => vfsInvalidate("/Neighbors"));

  // React to network up / down. property.on fires immediately with the
  // current value, so guard the bootstrap path against that initial call
  // (prev is undefined on the first fire).
  _unsubNetwork = networkState.on((next: string, prev: string) => {
    if (prev === undefined) return;
    if (next !== prev) recomputeLobby();
  });

  // Any VM reachability toggle keeps the lobby up even with Sharing off
  // (plan L7 lifecycle decoupling). Seed from the persisted policy now, and
  // track changes.
  syncReason("reach", hasAnyReachable());
  _unsubReach = busOn(TOPIC_REACH_CHANGED, () => syncReason("reach", hasAnyReachable()));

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
    notifyServicesChanged();
    vfsInvalidate("/Neighbors");
    // The toggle only adds/removes the "sharing" REASON — the lobby stays up
    // when another reason (reach/connect) still holds it; file access itself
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

async function startLobby() {
  try {
    await lobby.start();
    host.start();
    client.start();
    guestConnect.start();
    // Roster may already have entries (peers' hellos arrive between
    // joinRoom and our first listener firing) — kick a re-render.
    vfsInvalidate("/Neighbors");
    notifyServicesChanged();
  } catch (e) {
    console.error("[net-fs] bootstrap failed:", e);
  }
}

function stopLobby() {
  try {
    guestConnect.stop();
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
  notifyServicesChanged();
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
