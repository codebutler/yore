// lan-divert.ts — outbound keyed-LAN divert (plan L7 client half).
//
// A guest TCP SYN whose destination lies in the keyed LAN block
// (fdcb:a000::/20) but NOT under this pc's own /64 is a cross-pc guest
// connect: never Wisp, never refused-by-default. The TUN terminators
// (wan.ts / sink.ts) call tryHandleKeyedLanTcp before their Wisp/refuse
// fallthrough; we accept the connection, resolve the prefix to a peer key
// (DNS-seeded cache first, roster scan fallback — AMBIGUITY FAILS CLOSED,
// see js/net-fs/lan-prefix.ts), VERIFY the resolved full key against the
// dest with matchesLanPrefix (the 40-bit hint is not proof of ownership),
// then splice the guest's byte stream onto a net-fs guestConnect stream.
//
// Own-prefix dests arriving on the TUN are closed: guests reach LAN
// neighbors on-LAN through the bridge; the TUN only ever sees off-LAN
// traffic, so an own-prefix dest here is a routing anomaly, not a hairpin.
//
// The default deps are loaded lazily (dynamic import) so wan.ts/sink.ts —
// both bun-tested headless — never statically drag the net-fs/Trystero
// graph in. Tests inject fakes (lan-divert.test.ts).

import { formatIp } from "../wan/codecs.ts";
import type { TCPConnection } from "../wan/slirp.ts";
import {
  isKeyedLanAddress,
  fromLanAddress,
  matchesLanPrefix,
  IDENTITY_NET_FS,
} from "../yore6-addr.ts";
import { adaptTcpConnection } from "./dispatch.ts";
import { lanPrefixCache } from "./prefix-cache.ts";
import type { TcpConn } from "../services.ts";

const dbgEnabled = () => {
  try {
    return globalThis.localStorage?.getItem("yore.vnet.yore6Debug") === "1";
  } catch {
    return false;
  }
};
function dbg(...args: unknown[]) {
  if (dbgEnabled()) console.log("[vnet-lan6]", ...args);
}

export type RosterResolution = { pubkey: string } | { ambiguous: true } | null;

export interface LanDivertDeps {
  /** This pc's own net-fs pubkey (null before identity load). */
  ownPubkey(): string | null;
  /** DNS/hello-seeded `prefix → fullkey` cache lookup. */
  cachedKeyFor(prefixBytes: Uint8Array): string | null;
  /** Roster-scan fallback (fail-closed on ambiguity). */
  resolveByRoster(prefixBytes: Uint8Array): RosterResolution;
  /** Open the guestConnect stream to the resolved peer. */
  openStream(
    pubkey: string,
    req: { destAddr: string; destPort: number; srcAddr?: string; srcPort?: number },
  ): Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }>;
  /** Kick the transport (net-fs lobby) so a RETRY can succeed. */
  ensureTransport?(): void;
}

async function liveDeps(): Promise<LanDivertDeps> {
  const gc = await import("../../net-fs/guest-connect.ts");
  const id = await import("../../net-fs/identity.ts");
  const boot = await import("../../net-fs/bootstrap.ts");
  return {
    ownPubkey: () => id.getIdentitySync()?.pubkey ?? null,
    cachedKeyFor: (p) => lanPrefixCache.get(p),
    resolveByRoster: (p) => gc.resolvePeerByLanPrefix(p),
    openStream: (pk, req) => gc.openGuestStream(pk, req),
    ensureTransport: () => boot.ensureGuestConnectTransport(),
  };
}

/**
 * If dest ∈ fdcb:a000::/20, claim the connection. Returns true when claimed
 * (caller must not Wisp/refuse). The connection is ACCEPTED synchronously
 * (the slirp dispatcher requires it) and resolution/splice run async — a
 * failure closes the established connection (FIN), which guest apps surface
 * as an ordinary connect/reset failure.
 */
export function tryHandleKeyedLanTcp(
  conn: TCPConnection,
  destIp: Uint8Array,
  destPort: number,
  depsOverride?: LanDivertDeps,
): boolean {
  if (!isKeyedLanAddress(destIp)) return false;

  const destAddr = formatIp(destIp);
  if (!fromLanAddress(destIp)) {
    dbg("rst: unknown identity nibble", destAddr);
    conn.close();
    return true;
  }

  const socket = adaptTcpConnection(conn);
  conn.accept();
  const srcAddr = formatIp(conn.pdest);
  const srcPort = conn.dport;

  void (async () => {
    try {
      const deps = depsOverride ?? (await liveDeps());

      const own = deps.ownPubkey();
      if (own && matchesLanPrefix(IDENTITY_NET_FS, own, destIp)) {
        // Own-prefix on the TUN — see the module header.
        dbg("close: own-prefix dest on TUN", destAddr);
        conn.close();
        return;
      }

      let key = deps.cachedKeyFor(destIp);
      if (!key) {
        const res = deps.resolveByRoster(destIp);
        if (!res || "ambiguous" in res) {
          dbg(
            res ? "close: ambiguous prefix (fail closed)" : "close: no peer for prefix",
            destAddr,
          );
          deps.ensureTransport?.(); // a retry after the lobby joins can succeed
          conn.close();
          return;
        }
        key = res.pubkey;
      }

      // Verify before splicing — the hint is a rejection check, the full
      // resolved key is the routing authority (plan: hint truncation).
      if (!matchesLanPrefix(IDENTITY_NET_FS, key, destIp)) {
        dbg("close: resolved key fails prefix verification", destAddr, key);
        lanPrefixCache.drop(destIp);
        conn.close();
        return;
      }

      dbg("splice", `[${srcAddr}]:${srcPort}`, "→", `[${destAddr}]:${destPort}`, "peer", key);
      const stream = await deps.openStream(key, { destAddr, destPort, srcAddr, srcPort });
      spliceBoth(socket, stream);
    } catch (e) {
      dbg("close: divert failed", destAddr, e);
      try {
        conn.close();
      } catch {
        /* ignore */
      }
    }
  })();

  return true;
}

/** Bidirectional pipe; either side ending tears the other down. */
function spliceBoth(
  a: TcpConn,
  b: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> },
) {
  void a.readable.pipeTo(b.writable).catch(() => {});
  void b.readable.pipeTo(a.writable).catch(() => {});
}
