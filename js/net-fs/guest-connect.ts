// guest-connect.ts — LIVE wiring of the guest-connect engine (plan L7/L8)
// onto the net-fs lobby actions. The pure engine (protocol handling, stream
// registry, chunking) lives in guest-connect-engine.ts so bun tests import it
// without dragging the Trystero/network graph in.

import {
  createGuestConnectEngine,
  type GuestConnectEngine,
  type GcDuplex,
  type GcOpenRequest,
} from "./guest-connect-engine.ts";
import { resolveByLanPrefixIn, type PrefixResolution } from "./lan-prefix.ts";
import { getActions, getRoster, findPeerByPubkey } from "./lobby.ts";
import { getIdentitySync } from "./identity.ts";
import { SELF } from "../network/index.ts";

export type { GcDuplex, GcOpenRequest } from "./guest-connect-engine.ts";

let liveEngine: GuestConnectEngine | null = null;
let started = false;

function makeLiveEngine(): GuestConnectEngine {
  return createGuestConnectEngine({
    send(msg, target) {
      const actions = getActions();
      // The engine replies to an inbound message using its string peer scope;
      // a loopback (SELF) message stringifies as the symbol's description, so
      // map it back to the sentinel or the reply targets a nonexistent peer.
      const resolved = target === SELF || String(target) === String(SELF) ? SELF : target;
      actions?.sendGc(msg, resolved as string | typeof SELF);
    },
    pubkeyOf(peerId) {
      for (const rec of getRoster()) if (rec.peerId === peerId) return rec.pubkey;
      // Loopback (SELF) delivery: our own key.
      const self = getIdentitySync();
      if (self && String(peerId) === String(SELF)) return self.pubkey;
      return null;
    },
    async serveConnect(requesterPubkey, open) {
      const inbound = await import("../vnet/lan-inbound.ts");
      return inbound.serveGuestConnect(requesterPubkey, open);
    },
    async resolveLocalVmName(vmLabel) {
      // The VM label table is L6's js/vnet/vm-names.ts; addresses come from
      // the per-port learning table (getPortAddrs). Dynamic imports keep the
      // net-fs → vnet/index edge lazy (no static cycle).
      try {
        const [names, vnet] = await Promise.all([
          import("../vnet/vm-names.ts"),
          import("../vnet/index.ts"),
        ]);
        return names.resolveVmLabel(vmLabel, vnet.getPortAddrs);
      } catch {
        return null;
      }
    },
  });
}

/** Bind the recv handler on the live lobby actions (called by bootstrap). */
export function start(): void {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  liveEngine = makeLiveEngine();
  actions.recvGc((payload, peerId) => {
    liveEngine?.handleMessage(payload, String(peerId));
  });
  started = true;
  // Register the remote VM-name resolver with the proxy DNS seam (plan L6/L7:
  // foreign-key VM names resolve via the guest-connect resolveName sub-action).
  void import("../vnet/proxy/dns.ts")
    .then((dns) =>
      dns.setRemoteVmNameResolver((pubkey, label) => resolveRemoteVmName(pubkey, label)),
    )
    .catch(() => {});
}

export function stop(): void {
  liveEngine?.closeAll();
  liveEngine = null;
  started = false;
  void import("../vnet/proxy/dns.ts")
    .then((dns) => dns.setRemoteVmNameResolver(null))
    .catch(() => {});
}

/** Live roster wrapper for the L7 prefix→peer fallback (fail-closed). */
export function resolvePeerByLanPrefix(prefixBytes: Uint8Array): PrefixResolution {
  return resolveByLanPrefixIn(
    getRoster().map((r) => r.pubkey),
    prefixBytes,
  );
}

/**
 * Open a cross-pc guest stream to a guest behind `pubkey` (L7 client half).
 * Requires the peer online in the lobby roster.
 */
export async function openGuestStream(pubkey: string, req: GcOpenRequest): Promise<GcDuplex> {
  if (!liveEngine) throw new Error("EOFFLINE");
  const target = findPeerByPubkey(pubkey);
  if (!target) throw new Error("EOFFLINE");
  return liveEngine.open(target, target, req);
}

/** Resolve `<vmLabel>` on the pc owning `pubkey` (30s-TTL; null = NXDOMAIN). */
export async function resolveRemoteVmName(pubkey: string, vmLabel: string): Promise<string | null> {
  if (!liveEngine) return null;
  const target = findPeerByPubkey(pubkey);
  if (!target) return null;
  return liveEngine.resolveName(target, target, vmLabel);
}

/**
 * App-level echo to the pc owning `pubkey` over the P2P wire (the shell's
 * `ping`). Our own key round-trips through the SELF loopback. Resolves the
 * RTT in ms, or null on timeout (reads as packet loss upstream). Throws
 * EOFFLINE when the lobby is down, EHOSTUNREACH when the peer isn't in the
 * roster.
 */
export async function pingPeer(
  pubkey: string,
  opts: { timeoutMs?: number } = {},
): Promise<number | null> {
  if (!liveEngine) throw new Error("EOFFLINE");
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey) {
    return liveEngine.ping(SELF, String(SELF), opts.timeoutMs);
  }
  const target = findPeerByPubkey(pubkey);
  if (!target) throw new Error("EHOSTUNREACH");
  return liveEngine.ping(target, target, opts.timeoutMs);
}
