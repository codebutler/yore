// Authenticated raw-packet forwarding and inbound policy at the YoreNet TUN.
// lwIP owns every protocol state machine and route; this object only maps the
// selected peer next hop and filters what may come in: to a guest by the
// guest's policy, to this computer by the ports that are open to neighbors.

import type { ReachPolicy } from "../reach-policy.ts";
import {
  FlowTable,
  allowsUnsolicitedGuestPacket,
  allowsUnsolicitedNodePacket,
  isFromOpenPort,
  type OpenPort,
} from "./firewall.ts";
import { parseIpv6Packet } from "./packet.ts";
import { isComputerAddress, resolveOverlayDestination, sourceMatchesPeer } from "./routing.ts";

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
  /** Whether neighbors may reach this computer itself on a port. */
  openPort: OpenPort;
  debug?(message: string, ...details: unknown[]): void;
}

function bytes(payload: unknown): Uint8Array | null {
  if (payload instanceof Uint8Array) return new Uint8Array(payload);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  return null;
}

export function createOverlayTransport(deps: OverlayTransportDeps) {
  const flows = new FlowTable();
  // This computer's own connections may be idle for long (a terminal, a chat).
  const nodeFlows = new FlowTable({ tcpTtl: 3 * 60 * 60_000, udpTtl: 5 * 60_000 });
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
      const computer = destination.kind === "node" ? destination.pubkey : null;
      if (source.kind === "guest" && source.local) flows.observeOutbound(packet, computer);
      // An open port's answers need no entry: what comes to it is let in anyway.
      if (source.kind === "node" && source.local && !isFromOpenPort(packet, deps.openPort))
        nodeFlows.observeOutbound(packet, computer);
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
      // A key's network address carries only part of the key, so another key
      // can share it. What comes from outside never comes from here.
      if (sourceMatchesPeer(parsed.src, own)) {
        dbg("drop inbound", "source is this computer's own network");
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

      const computer = isComputerAddress(parsed.src, sender) ? sender : null;
      if (
        destination.kind === "node" &&
        !nodeFlows.allowsReturn(packet, computer) &&
        !allowsUnsolicitedNodePacket(packet, deps.openPort)
      ) {
        dbg("drop inbound", "port is not open to neighbors");
        return;
      }
      if (destination.kind === "guest") {
        const guest = deps.findGuest(parsed.dest);
        if (!guest) {
          dbg("drop inbound", "unknown local guest");
          return;
        }
        if (
          !flows.allowsReturn(packet, computer) &&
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
      nodeFlows.clear();
    },
  };
}
