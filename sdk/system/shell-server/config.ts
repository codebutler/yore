// Shell-server master switch. Default OFF — exposing a shell is more
// sensitive than net-web's default-on site serving. Persisted in
// localStorage for a sync read (Task Manager / bootstrap).

import { servingSwitch } from "../sharing/internal/serving-switch.ts";
import { access } from "./internal/access.ts";
import { shellServerWorkerTransport } from "./internal/transport.ts";

export const TOPIC_SERVING_ENABLED = "yore.shellServer.enabled";

const serving = servingSwitch("yore.shellServer.serving", TOPIC_SERVING_ENABLED, () => false);
export const servingEnabledProp = serving.state;
export const setServingEnabled = serving.set;
export const followServing = serving.follow;

export function getServingEnabledSync() {
  return servingEnabledProp.get();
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
