// Live Trystero wiring for the generic YoreNet raw-IPv6 packet transport.

import { SELF } from "../../yorenet/internal/fabric.ts";
import { findGuestPortByIp6 } from "../../vnet.ts";
import { createOverlayTransport } from "../../vnet/internal/overlay/transport.ts";
import { getReachPolicy } from "../../vnet/internal/reach-policy.ts";
import { neighborsMayReach } from "../../vnet/internal/services.ts";
import { formatIp } from "../../vnet/internal/wan/codecs.ts";
import { injectYoreNetPacket, setYoreNetOutbound } from "../../vnet/internal/yorenet-tun.ts";
import { getIdentitySync } from "../identity.ts";
import { findPeerByPubkey, getActions, getRoster } from "./lobby.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

let started = false;

function dbg(message: string, ...details: unknown[]): void {
  if (readLocalStorage("yore.vnet.overlayDebug") === "1")
    console.log("[vnet-overlay]", message, ...details);
}

const transport = createOverlayTransport({
  ownPubkey: () => getIdentitySync()?.pubkey ?? null,
  peers: () =>
    getRoster()
      .filter((peer) => findPeerByPubkey(peer.pubkey) === peer.peerId)
      .map((peer) => ({ peerId: peer.peerId, pubkey: peer.pubkey })),
  send(packet, peerId) {
    return getActions()?.sendIp6(packet, peerId);
  },
  inject: injectYoreNetPacket,
  findGuest: (address) => findGuestPortByIp6(formatIp(address)),
  policy: getReachPolicy,
  openPort: neighborsMayReach,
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
  setYoreNetOutbound(transport.outbound.bind(transport));
  actions.recvIp6((payload, peerId) => {
    const id = String(peerId);
    if (id === String(SELF)) return;
    transport.inbound(payload, id);
  });
}

export function stop(): void {
  if (!started) return;
  started = false;
  // The flows stay: the stack keeps its connections while YoreNet is away.
  setYoreNetOutbound(null);
  dbg("stop");
}

export function clearOverlayFlowState(): void {
  transport.clear();
  dbg("flow state cleared");
}

export function isOverlayStarted(): boolean {
  return started;
}
