// Net-fs bootstrap. Called once at desktop init; wires the lobby up to
// the network state machine in js/network.js. Joins the yore-netfs room
// whenever the network is online; tears down cleanly when it isn't.
//
// Does NOT auto-dial. The user opens the network via Buzz / the
// network tray icon / or (the inviting path) by entering /Network in
// Filer — see ensureNetworkForBrowse() below for the lazy-dial helper
// that the netFS backend can call when /Network is first navigated.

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

let booted = false;
let _unsubLobby = null;
let _unsubNetwork = null;
let _unsubEnabled = null;
let pendingEnsure: Promise<void> | null = null;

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

  // Warm the machine identity so self-listing under /Network and
  // client.resolvePeer → SELF work before the first announce.
  await getIdentity().catch((e) => console.warn("[net-fs] identity load failed:", e));

  registerService("sharing", {
    label: "Sharing",
    isActive: isSharingActive,
    quit: () => setSharingEnabled(false),
  });

  // Re-render /Network whenever the host roster changes.
  _unsubLobby = busOn(TOPIC_ROSTER_CHANGED, () => vfsInvalidate("/Network"));

  // React to network up / down. property.on fires immediately with the
  // current value, so guard the bootstrap path against that initial call
  // (prev is undefined on the first fire).
  _unsubNetwork = networkState.on((next: string, prev: string) => {
    if (prev === undefined) return;
    if (next === "online" && prev !== "online")
      maybeStartLobby().catch((e) => {
        console.warn("[net-fs] start lobby failed:", e);
      });
    if (prev === "online" && next !== "online") stopLobby();
  });

  // React to the user enabling/disabling the service. When toggled on
  // while the network is up, bring the lobby back. When toggled off,
  // tear it down so peers immediately stop seeing us. Either way fire
  // notifyServicesChanged so Task Manager refreshes the row right away
  // (don't wait for the lobby teardown microtask chain — the user-facing
  // toggle is already the source of truth for isSharingActive).
  // Also invalidate /Network so the self folder appears/disappears with
  // the toggle (roster-changed alone won't fire for that).
  _unsubEnabled = sharingEnabledProp.on((enabled: boolean, prev: boolean | undefined) => {
    // property.on fires immediately with current value; skip the boot
    // call so we don't tear/build the lobby before maybeStartLobby below.
    if (prev === undefined) return;
    notifyServicesChanged();
    vfsInvalidate("/Network");
    if (enabled && getState() === "online") {
      maybeStartLobby().catch((e) => console.warn("[net-fs] start after enable failed:", e));
    } else if (!enabled) {
      stopLobby();
    }
  });

  if (getState() === "online") {
    await maybeStartLobby();
  } else {
    // Sharing may still be on while offline — show the self folder now
    // that identity is warm (opening it dials via ensureNetworkForBrowse).
    vfsInvalidate("/Network");
  }
}

async function maybeStartLobby() {
  if (!(await getSharingEnabled())) return;
  return startLobby();
}

async function startLobby() {
  try {
    await lobby.start();
    host.start();
    client.start();
    // Roster may already have entries (peers' hellos arrive between
    // joinRoom and our first listener firing) — kick a re-render.
    vfsInvalidate("/Network");
    notifyServicesChanged();
  } catch (e) {
    console.error("[net-fs] bootstrap failed:", e);
  }
}

function stopLobby() {
  try {
    client.stop();
  } catch {}
  try {
    host.stop();
  } catch {}
  try {
    lobby.stop();
  } catch {}
  vfsInvalidate("/Network");
  notifyServicesChanged();
}

// Lazy dial helper. The netFS backend calls this from `list('/')` and
// `stat('/')` so navigating into /Network triggers the network connect
// modal when offline. Idempotent and non-throwing — failures surface as
// an empty /Network listing, which is the right UX.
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

// Browsing /Network is a read action; clients dial peers even when their
// own sharing toggle is off. That switch only governs whether *peers*
// can see *us*.
