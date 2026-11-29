// Authenticated raw-packet forwarding and guest policy at the YoreNet TUN.
// lwIP owns every protocol state machine and route; this object only maps the
// selected peer next hop and filters packets crossing into a guest subnet.

import type { ReachPolicy } from "../reach-policy.ts";
import { GuestFlowTable, allowsUnsolicitedGuestPacket } from "./firewall.ts";
import { parseIpv6Packet } from "./packet.ts";
import { resolveOverlayDestination, sourceMatchesPeer } from "./routing.ts";

export interface OverlayPeer {
  peerId: string;
  pubkey: string;
}

export interface OverlayTransportDeps {
  ownPubkey(): string | null;
  peers(): OverlayPeer[];
  send(packet: Uint8Array, peerId: string): void | Promise<void>;
  inject(packet: Uint8Array): unknown;
  findGuest(address: Uint8Array): { mac: string } | null;
  policy(mac: string): ReachPolicy | null;
  debug?(message: string, ...details: unknown[]): void;
}

function bytes(payload: unknown): Uint8Array | null {
  if (payload instanceof Uint8Array) return new Uint8Array(payload);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  return null;
}

export function createOverlayTransport(deps: OverlayTransportDeps) {
  const flows = new GuestFlowTable();
  const dbg = (message: string, ...details: unknown[]) => deps.debug?.(message, ...details);

  return {
    outbound(packet: Uint8Array): void | Promise<void> {
      const parsed = parseIpv6Packet(packet);
      const own = deps.ownPubkey();
      if (!parsed || !own || !sourceMatchesPeer(parsed.src, own)) {
        dbg("drop outbound: malformed or spoofed source");
        return;
      }

      const peers = deps.peers();
      const keys = peers.map((peer) => peer.pubkey);
      const source = resolveOverlayDestination(parsed.src, own, keys);
      if (source.kind === "guest" && source.local) flows.observeOutbound(packet);

      const destination = resolveOverlayDestination(parsed.dest, own, keys);
      if (destination.kind === "drop") {
        dbg("drop outbound", destination.reason);
        return;
      }
      if (destination.local) {
        dbg("drop outbound", "local destination escaped FIB");
        return;
      }
      const peer = peers.find((candidate) => candidate.pubkey === destination.pubkey);
      if (!peer) {
        dbg("drop outbound", "owner offline");
        return;
      }
      dbg("tx", packet.length, destination.pubkey.slice(0, 8));
      return deps.send(new Uint8Array(packet), peer.peerId);
    },

    inbound(payload: unknown, peerId: string): void {
      const packet = bytes(payload);
      const parsed = packet ? parseIpv6Packet(packet) : null;
      const own = deps.ownPubkey();
      const peers = deps.peers();
      const sender = peers.find((peer) => peer.peerId === peerId)?.pubkey;
      if (!packet || !parsed || !own || !sender || !sourceMatchesPeer(parsed.src, sender)) {
        dbg("drop inbound", "malformed, unknown sender, or spoofed source");
        return;
      }

      const destination = resolveOverlayDestination(
        parsed.dest,
        own,
        peers.map((peer) => peer.pubkey),
      );
      if (destination.kind === "drop") {
        dbg("drop inbound", destination.reason);
        return;
      }
      if (!destination.local) {
        dbg("drop inbound", "transit attempt");
        return;
      }

      if (destination.kind === "guest") {
        const guest = deps.findGuest(parsed.dest);
        if (!guest) {
          dbg("drop inbound", "unknown local guest");
          return;
        }
        if (
          !flows.allowsReturn(packet) &&
          !allowsUnsolicitedGuestPacket(packet, deps.policy(guest.mac))
        ) {
          dbg("drop inbound", "guest firewall", guest.mac);
          return;
        }
      }
      dbg("rx", packet.length, sender.slice(0, 8));
      void Promise.resolve(deps.inject(packet)).catch((error: unknown) => {
        console.error("[vnet-overlay] guest injection failed", error);
      });
    },

    clear(): void {
      flows.clear();
    },
  };
}
