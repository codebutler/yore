// Shell-server master switch. Default OFF — exposing a shell is more
// sensitive than net-web's default-on site serving. Persisted in
// localStorage for a sync read (Task Manager / bootstrap).

import { systemPreference } from "../../platform/system-preferences.ts";
import { property as busProperty } from "../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../platform/storage.ts";
import { access } from "./internal/access.ts";
import { shellServerWorkerTransport } from "./internal/transport.ts";

const SERVING_KEY = systemPreference("yore.shellServer.serving");
export const TOPIC_SERVING_ENABLED = "yore.shellServer.enabled";

function readServing() {
  try {
    return readLocalStorage(SERVING_KEY) === "1";
  } catch {
    return false;
  }
}

export const servingEnabledProp = busProperty(TOPIC_SERVING_ENABLED, readServing());

export function getServingEnabledSync() {
  return servingEnabledProp.get();
}

export function setServingEnabled(on: boolean) {
  try {
    writeLocalStorage(SERVING_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
  servingEnabledProp.set(on);
  return on;
}

/** Default winsize for headless / telnet sessions before NAWS arrives. */
export const DEFAULT_WINSIZE = { cols: 80, rows: 24 } as const;

/** Who may open a remote shell here without being asked, and who is refused
 *  without being asked (Settings ▸ YoreNet ▸ Remote Shell lists them). */
export const shellPeers = access.state;

/** Forgets a requester's trust or block so they are asked again. False while
 *  a remote viewer is driving this desktop. */
export function forgetShellPeer(pubkey: string): boolean {
  const remote = shellServerWorkerTransport();
  if (remote) return remote.forgetPeer(pubkey);
  return access.forget(pubkey);
}
