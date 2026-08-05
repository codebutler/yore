// lan-inbound.ts — the SERVING half of cross-pc guest reachability (plan L8).
//
// A peer's gateway sends a guestConnect `open { destAddr, destPort }` over
// the net-fs room (js/net-fs/guest-connect.ts, which dynamic-imports this
// module). This module validates the destination is a guest under THIS pc's
// keyed /64, applies the per-VM reachability policy (default OFF — no policy
// entry refuses), and connects INTO the guest.
//
// The connect cannot use lwIP's own TCP client — the vendored tcpip.mjs
// `stack.tcp.connect` is IPv4-only (see js/vnet/slirp-originate.ts's header
// for the audit) — so it is a host-originated TCP injected onto the wan0 TUN
// via the slirp originator. The SOURCE address is derived from the
// REQUESTER's keyed prefix (their claimed guest src when it verifies against
// their key; `<their-prefix>::1` otherwise), so the served guest sees a
// truthful, off-LAN remote address and its replies route back out the TUN.

import { fromLanAddress, matchesLanPrefix, toLanPrefix, IDENTITY_NET_FS } from "./yore6-addr.ts";
import { parseIpv6Text, formatIp } from "./wan/codecs.ts";
import { getOriginator } from "./slirp-originate.ts";
import { getReachPolicy, isPortAllowed } from "./reach-policy.ts";
import { getIdentitySync } from "../net-fs/identity.ts";
import { findGuestPortByIp6 } from "./index.ts";
import type { TcpConn } from "./services.ts";

export interface InboundOpen {
  destAddr: string;
  destPort: number;
  srcAddr?: string;
  srcPort?: number;
}

function err(code: string): Error {
  return new Error(code);
}

/**
 * Validate + policy-check + connect into a local guest. Rejects with an
 * Error whose message is a short E-code (sent back as the openResp error).
 */
export async function serveGuestConnect(
  requesterPubkey: string,
  open: InboundOpen,
): Promise<TcpConn> {
  // 1. The dest must be a keyed-LAN address under OUR OWN prefix.
  let dest: Uint8Array;
  try {
    dest = parseIpv6Text(open.destAddr);
  } catch {
    throw err("EINVAL");
  }
  if (!fromLanAddress(dest)) throw err("EADDRNOTAVAIL");
  const me = getIdentitySync();
  if (!me || !matchesLanPrefix(IDENTITY_NET_FS, me.pubkey, dest)) throw err("EADDRNOTAVAIL");

  // 2. Resolve the owning guest port (learned addresses) → policy by MAC.
  //    Default OFF: an address no learner has seen, or a VM with no policy
  //    entry / toggle off / port not allowlisted, all refuse identically.
  const port = findGuestPortByIp6(formatIp(dest));
  if (!port) throw err("ECONNREFUSED");
  if (!isPortAllowed(getReachPolicy(port.mac), open.destPort)) throw err("ECONNREFUSED");

  // 3. Source address: the requester's claimed guest src when it verifies
  //    against THEIR key (hint truncation is why we verify — see the plan's
  //    security notes); otherwise their `<prefix>::1` gateway address.
  let src: Uint8Array | null = null;
  if (open.srcAddr) {
    try {
      const claimed = parseIpv6Text(open.srcAddr);
      if (matchesLanPrefix(IDENTITY_NET_FS, requesterPubkey, claimed)) src = claimed;
    } catch {
      /* fall through to the synthesized source */
    }
  }
  if (!src) {
    const p = toLanPrefix(IDENTITY_NET_FS, requesterPubkey).bytes;
    src = new Uint8Array(p);
    src[15] = 0x01;
  }

  // 4. Originate through the TUN slirp (requires the TUN terminator up).
  const orig = getOriginator();
  if (!orig) throw err("ENETDOWN");
  // The claimed source PORT is deliberately not reused — a fixed remote port
  // could collide with a live tuple in the slirp's table; an ephemeral local
  // port keeps tuples unique while the source ADDRESS stays truthful.
  return orig.connect6({ srcIp: src, dstIp: dest, dstPort: open.destPort });
}
