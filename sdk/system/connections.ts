// The computer's own network connections, where Yore runs on a computer whose
// network it may set up: which are up, the Wi-Fi networks in reach, and
// joining one. In a browser there are none (`hasConnections()` is false) and
// the network Yore sets up is its own (network.ts).
//
// TypeScript only: a script does not join networks or see their names.

import { systemNetworkHost, type SystemNetworkState } from "../platform/system-network.ts";
import { signal, type ReadSignal } from "../std/signal.ts";

export { WifiPasswordError } from "../platform/system-network.ts";
export type { NetworkDevice, SystemNetworkState, WifiNetwork } from "../platform/system-network.ts";

/** Whether this computer's network can be set up here. */
export function hasConnections(): boolean {
  return systemNetworkHost() !== null;
}

function host() {
  const bound = systemNetworkHost();
  if (!bound) throw new Error("This computer's network cannot be set up from here");
  return bound;
}

/** The network now, and as it changes, until `signal` aborts. Null until it
 *  is first read, and while nothing manages it. */
export function followConnections(ended: AbortSignal): ReadSignal<SystemNetworkState | null> {
  const state = signal(host().read());
  const stop = host().subscribe(() => {
    state.set(host().read());
  });
  ended.addEventListener("abort", stop, { once: true });
  return state;
}

/** Looks for Wi-Fi networks again. */
export function scanWifi(): void {
  host().scan();
}

export function setWifi(on: boolean): Promise<void> {
  return host().setWifi(on);
}

/** Joins a Wi-Fi network; resolves once on it, rejects with why not
 *  (a `WifiPasswordError` when the password was refused). `calledOff` stops
 *  it. */
export function joinWifi(
  network: string,
  password?: string,
  calledOff?: AbortSignal,
): Promise<void> {
  return host().join(network, password, calledOff);
}

export function forgetWifi(network: string): Promise<void> {
  return host().forget(network);
}

/** Connects a device, or disconnects it. */
export function setDeviceConnected(device: string, connected: boolean): Promise<void> {
  return host().setConnected(device, connected);
}
