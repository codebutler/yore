// Net-web bootstrap. Called once at desktop init; wires the lobby to the
// network state machine. Joins the yore-netweb room whenever the network is
// online — so you discover peers' sites and serve your own /Home/Site — and
// tears down when the network goes away.
//
// Does NOT auto-dial. Surf calls ensureNetworkForBrowse() when it opens. Where
// the desktop's services are another process's (Linux), that joins the web to
// browse it and serves nobody: only start() and startWeb() serve the user's site.

import { getState, ensureOnline, networkState } from "../../yorenet.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import { emit as busEmit } from "../../bus.ts";
import {
  getWebIdentity,
  followServing,
  servingEnabledProp,
  getServingEnabledSync,
  setServingEnabled,
} from "../config.ts";
import * as lobby from "./lobby.ts";
import { TOPIC_READY } from "./lobby.ts";
import * as host from "./host.ts";
import * as client from "./client.ts";

let booted = false;
let unsubscribe: Array<() => unknown> = [];
let unfollow: (() => void) | null = null;
// The resolved value is never read (see ensureNetworkForBrowse below) — only
// used as an in-flight guard — so `unknown` rather than typing out
// ensureOnline()'s (untyped-JS) resolution value.
let pendingEnsure: Promise<unknown> | null = null;

// Active = serving switch on AND the network up so peers can reach us.
function isWebActive() {
  return getServingEnabledSync() && getState() === "online";
}

/** Tells the desktop's list of services (Task Manager) that this one began or
 *  ended, where there is a desktop. */
let servicesChanged = () => {};

/** Serves the user's site, and browses, as a service of the desktop. */
export async function start() {
  if (lobby.isHosting()) return;
  registerService("web-server", {
    label: "Web Server",
    isActive: isWebActive,
    quit: () => setServingEnabled(false),
  });
  servicesChanged = notifyServicesChanged;
  await startWeb();
}

/** The same with no desktop around it: a service of the computer's own. */
export async function startWeb() {
  if (lobby.isHosting()) return;
  lobby.setHosting(true);
  unfollow = followServing();
  if (!booted) return join();
  // Somebody browsed first.
  if (getState() === "online") await startAll();
  if (lobby.isStarted()) await lobby.broadcastHello();
}

async function join() {
  if (booted) return;
  booted = true;

  // Warm the machine identity so self-listing (getServers includes us) and
  // loopback self-detection work before the first announce.
  await getWebIdentity().catch((e: unknown) => {
    console.warn("[net-web] identity load failed:", e);
  });

  unsubscribe = [
    networkState.on((next: string, prev: string | undefined) => {
      if (prev === undefined) return;
      if (next === "online" && prev !== "online") {
        startAll().catch((e: unknown) => {
          console.warn("[net-web] start failed:", e);
        });
      }
      if (prev === "online" && next !== "online") stopAll();
    }),
    // Re-announce + refresh the Task Manager row when serving is toggled.
    servingEnabledProp.on((_v: boolean, prev: boolean | undefined) => {
      if (prev === undefined) return;
      servicesChanged();
      if (lobby.isStarted())
        lobby.broadcastHello().catch((error: unknown) => {
          console.warn("[net-web] re-announce failed:", error);
        });
    }),
  ];

  if (getState() === "online") await startAll();
}

async function startAll() {
  try {
    await lobby.start();
    if (lobby.isHosting()) host.start();
    client.start();
    servicesChanged();
    // Signal readiness so a pending Surf load can retry now that the room is
    // joined and the request/response handlers are wired.
    busEmit(TOPIC_READY);
  } catch (e) {
    console.error("[net-web] bootstrap failed:", e);
  }
}

/** Undoes start() when the desktop session ends (see shell-server's). */
export function stop() {
  if (!booted) return;
  booted = false;
  lobby.setHosting(false);
  unfollow?.();
  unfollow = null;
  for (const off of unsubscribe.splice(0)) off();
  try {
    client.stop();
  } catch {}
  try {
    host.stop();
  } catch {}
  try {
    lobby.stop();
  } catch {}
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
  servicesChanged();
}

// Lazy dial helper — Surf calls this on open so the network connect modal
// appears when offline. Idempotent and non-throwing.
export function ensureNetworkForBrowse() {
  join().catch((e: unknown) => {
    console.warn("[net-web] start failed:", e);
  });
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
