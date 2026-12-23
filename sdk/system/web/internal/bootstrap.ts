// Net-web bootstrap. Called once at desktop init; wires the lobby to the
// network state machine. Joins the yore-netweb room whenever the network is
// online — so you discover peers' sites and serve your own /Home/Site — and
// tears down when the network goes away.
//
// Does NOT auto-dial. Surf calls ensureNetworkForBrowse() when it opens.

import { getState, ensureOnline, networkState } from "../../yorenet.ts";
import { registerService, notifyServicesChanged } from "../../apps.ts";
import { emit as busEmit } from "../../bus.ts";
import {
  getWebIdentity,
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
// The resolved value is never read (see ensureNetworkForBrowse below) — only
// used as an in-flight guard — so `unknown` rather than typing out
// ensureOnline()'s (untyped-JS) resolution value.
let pendingEnsure: Promise<unknown> | null = null;

// Active = serving switch on AND the network up so peers can reach us.
function isWebActive() {
  return getServingEnabledSync() && getState() === "online";
}

export async function start() {
  if (booted) return;
  booted = true;

  // Warm the machine identity so self-listing (getServers includes us) and
  // loopback self-detection work before the first announce.
  await getWebIdentity().catch((e: unknown) => {
    console.warn("[net-web] identity load failed:", e);
  });

  registerService("web-server", {
    label: "Web Server",
    isActive: isWebActive,
    quit: () => setServingEnabled(false),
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
      notifyServicesChanged();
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
    host.start();
    client.start();
    notifyServicesChanged();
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
  notifyServicesChanged();
}

// Lazy dial helper — Surf calls this on open so the network connect modal
// appears when offline. Idempotent and non-throwing.
export function ensureNetworkForBrowse() {
  // Where the desktop's services are not this process's, the first who browses
  // starts this one.
  start().catch((e: unknown) => {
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
