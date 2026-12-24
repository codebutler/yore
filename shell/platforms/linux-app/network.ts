// The computer's network, as each Yore process on Linux reads it.
import { networkInterfaces } from "node:os";
import { createNativeNetwork } from "../../../sdk/platform/native/network.ts";
import type { NetworkHost } from "../../../sdk/platform/network-host.ts";

/** The computer's network, and whether YoreNet's peers can be reached on it.
 *  The WebRTC library loads with the first probe. */
export function linuxNetwork(peerConnection: () => typeof RTCPeerConnection): NetworkHost {
  const online = () =>
    Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some((address) => !address.internal),
    );
  return {
    ...createNativeNetwork(online),
    probe: (...args) => createNativeNetwork(online, peerConnection()).probe(...args),
  };
}
