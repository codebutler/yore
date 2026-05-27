// Net-web bootstrap. Called once at desktop init; wires the lobby to the
// network state machine. Joins the cb-netweb room whenever the network is
// online — so you discover peers' sites and serve your own auto-created
// /Home/Site — and tears down when the network goes away.
//
// Does NOT auto-dial. Surf calls ensureNetworkForBrowse() when it opens so
// entering the app brings the network up.

import { getState, ensureOnline, networkState } from "../network/index.js";
import { registerService, notifyServicesChanged } from "../app-registry.js";
import { getWebIdentity } from "./config.js";
import * as lobby from "./lobby.js";
import * as host from "./host.js";
import * as client from "./client.js";

let booted = false;
let pendingEnsure = null;

// Active whenever the network is up — every online machine serves its one
// auto-created site.
function isWebActive() {
  return getState() === "online";
}

export async function start() {
  if (booted) return;
  booted = true;

  // Warm the machine identity so self-listing (getServers includes us) and
  // loopback self-detection work before the first announce.
  await getWebIdentity().catch((e) => console.warn("[net-web] identity load failed:", e));

  registerService("web-server", { label: "Web Server", isActive: isWebActive });

  networkState.on((next, prev) => {
    if (prev === undefined) return;
    if (next === "online" && prev !== "online") {
      startAll().catch((e) => console.warn("[net-web] start failed:", e));
    }
    if (prev === "online" && next !== "online") stopAll();
  });

  if (getState() === "online") await startAll();
}

async function startAll() {
  try {
    await lobby.start();
    host.start();
    client.start();
    notifyServicesChanged();
  } catch (e) {
    console.error("[net-web] bootstrap failed:", e);
  }
}

function stopAll() {
  try {
    client.stop();
  } catch {}
  try {
    host.stop();
  } catch {}
  try {
    lobby.stop();
  } catch {}
  notifyServicesChanged();
}

// Lazy dial helper — Surf calls this on open so the network connect modal
// appears when offline. Idempotent and non-throwing.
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
