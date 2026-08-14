// Live Trystero wiring for the generic YoreNet raw-IPv6 packet transport.

import { SELF } from "../network/index.ts";
import { findGuestPortByIp6 } from "../vnet/index.ts";
import { createOverlayTransport } from "../vnet/overlay/transport.ts";
import { getReachPolicy } from "../vnet/reach-policy.ts";
import { formatIp } from "../vnet/wan/codecs.ts";
import { injectYoreNetPacket, setYoreNetOutbound } from "../vnet/yorenet-tun.ts";
import { getIdentitySync } from "./identity.ts";
import { findPeerByPubkey, getActions, getRoster } from "./lobby.ts";

let started = false;

function dbg(message: string, ...details: unknown[]): void {
  try {
    if (globalThis.localStorage?.getItem("yore.vnet.overlayDebug") === "1") {
      console.log("[vnet-overlay]", message, ...details);
    }
  } catch {
    /* headless */
  }
}

const transport = createOverlayTransport({
  ownPubkey: () => getIdentitySync()?.pubkey ?? null,
  peers: () =>
    getRoster()
      .filter((peer) => findPeerByPubkey(peer.pubkey) === peer.peerId)
      .map((peer) => ({ peerId: String(peer.peerId), pubkey: peer.pubkey })),
  send(packet, peerId) {
    return getActions()?.sendIp6(packet, peerId);
  },
  inject: injectYoreNetPacket,
  findGuest: (address) => findGuestPortByIp6(formatIp(address)),
  policy: getReachPolicy,
  debug: dbg,
});

export function start(): void {
  if (started) return;
  const actions = getActions();
  if (!actions) {
    dbg("start deferred: lobby actions unavailable");
    return;
  }
  started = true;
  dbg("start");
  setYoreNetOutbound(transport.outbound);
  actions.recvIp6((payload, peerId) => {
    const id = String(peerId);
    if (id === String(SELF)) return;
    transport.inbound(payload, id);
  });
}

export function stop(): void {
  if (!started) return;
  started = false;
  setYoreNetOutbound(null);
  transport.clear();
  dbg("stop");
}

export function clearOverlayFlowState(): void {
  transport.clear();
  dbg("flow state cleared");
}

export function isOverlayStarted(): boolean {
  return started;
}
