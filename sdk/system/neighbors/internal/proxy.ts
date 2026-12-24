// proxy.ts — Sharing / Neighbors (net-fs) yore6 + gateway 9P2000.L proxy plugin.
//
// Listens on TCP port 5640 (distinct from gateway-local VFS 9P on :564 so it
// never steals local VFS mount semantics). Loaded lazily via apps/filer's
// manifest `proxy:` declaration without opening Filer.
//
// Guest mount examples:
//   - Key-addressed peer (IPv6 yore6):
//       mount -t 9p -o trans=tcp,port=5640,version=9p2000.L alice-<k1>.<k2>.files.internal /mnt/alice
//   - Gateway browse all neighbors (IPv4 or LAN IPv6):
//       mount -t 9p -o trans=tcp,port=5640,version=9p2000.L 10.0.2.1 /mnt/neighbors
//   - Gateway single peer via aname (64-hex pubkey or unique hostname):
//       mount -t 9p -o trans=tcp,port=5640,version=9p2000.L,aname=<pubkey> 10.0.2.1 /mnt/alice

import type { ProxyConn, ProxyModule } from "../../vnet/internal/proxy/types.ts";
import { connSurface } from "../../vnet/internal/services.ts";
import { closeSending } from "../../vnet/internal/last-writes.ts";
import { createNinePFramer } from "../../vnet/internal/ninep-tcp.ts";
import {
  fromIpv6,
  IDENTITY_YORE,
  isYore6Address,
  matches,
  splitPubkeyDnsLabels,
} from "../../vnet/internal/yore6-addr.ts";
import {
  createNinePServer,
  type NinePServer,
} from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { decode, encode, E, P9 } from "../../../../vendor/linux-wasm/runtime/ninep/protocol.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import {
  createNeighborsNinePVfs,
  createPeerNinePVfs,
  type NetFsProxyEntry,
  type NetFsProxyFacade,
  type NetFsProxyPeer,
} from "./proxy-vfs.ts";

/** Guest-facing peer file-sharing 9P port (distinct from local VFS :564). */
export const PEER_NINEP_PORT = 5640;

const PUBKEY_RE = /^[0-9a-f]{64}$/i;

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.vnet.yore6Debug") === "1") {
    console.log("[netfs-proxy]", ...args);
  }
}

let facadeOverride: NetFsProxyFacade | null = null;

/** Test seam: inject a mock net-fs facade for headless bun tests. */
export function setNetFsProxyFacadeForTests(facade: NetFsProxyFacade | null): void {
  facadeOverride = facade;
}

async function loadFacade(): Promise<NetFsProxyFacade> {
  if (facadeOverride) return facadeOverride;
  const [{ getIdentitySync }, lobby, client, yorenet] = await Promise.all([
    import("../identity.ts"),
    import("./lobby.ts"),
    import("./client.ts"),
    import("../../yorenet.ts"),
  ]);
  return {
    async ensureNetwork() {
      if (yorenet.getState() === "offline") {
        await yorenet.ensureOnline().catch(() => {});
      }
    },
    ownIdentity() {
      const id = getIdentitySync();
      return id ? { pubkey: id.pubkey, hostname: id.hostname } : null;
    },
    getPeers() {
      return lobby.getRoster().map((p) => ({ pubkey: p.pubkey, hostname: p.hostname }));
    },
    async list(pubkey, remotePath) {
      return (await client.list(pubkey, remotePath)) as NetFsProxyEntry[];
    },
    async stat(pubkey, remotePath) {
      return (await client.stat(pubkey, remotePath)) as NetFsProxyEntry | null;
    },
    async read(pubkey, remotePath) {
      return (await client.read(pubkey, remotePath)) as NetFsProxyEntry | null;
    },
    write(pubkey, remotePath, record) {
      return client.write(pubkey, remotePath, record);
    },
  };
}

let dnsNamesCache: { name: string; pubkey: string }[] = [];

function peersToDnsNames(peers: NetFsProxyPeer[]): { name: string; pubkey: string }[] {
  const out: { name: string; pubkey: string }[] = [];
  const seen = new Set<string>();
  for (const p of peers) {
    const key = p.pubkey.toLowerCase();
    if (!PUBKEY_RE.test(key) || seen.has(key)) continue;
    seen.add(key);
    try {
      const { a, b } = splitPubkeyDnsLabels(key);
      const host = (p.hostname || "").trim().toLowerCase();
      out.push({
        name: host ? `${host}-${a}.${b}` : `${a}.${b}.pk`,
        pubkey: key,
      });
    } catch {
      /* skip invalid pubkeys */
    }
  }
  return out;
}

/**
 * Resolve a yore6 destination IPv6 address to a unique peer pubkey using own
 * identity + live net-fs roster. Returns null if unknown or ambiguous.
 */
export function resolvePeerForYore6(facade: NetFsProxyFacade, destAddr: string): string | null {
  const decoded = fromIpv6(destAddr);
  if (!decoded || decoded.identity !== IDENTITY_YORE) return null;
  const candidates = new Set<string>();
  const own = facade.ownIdentity();
  if (own && matches(IDENTITY_YORE, own.pubkey, destAddr)) {
    candidates.add(own.pubkey.toLowerCase());
  }
  for (const peer of facade.getPeers()) {
    if (matches(IDENTITY_YORE, peer.pubkey, destAddr)) {
      candidates.add(peer.pubkey.toLowerCase());
    }
  }
  if (candidates.size !== 1) return null;
  return [...candidates][0] ?? null;
}

function updateDnsCache(facade: NetFsProxyFacade): void {
  const peers: NetFsProxyPeer[] = [];
  const own = facade.ownIdentity();
  if (own) peers.push(own);
  peers.push(...facade.getPeers());
  dnsNamesCache = peersToDnsNames(peers);
}

export async function handleConnection(conn: ProxyConn): Promise<void> {
  const facade = await loadFacade();
  const isYore6 = Boolean(conn.destAddr && isYore6Address(conn.destAddr));

  if (isYore6) {
    const decoded = fromIpv6(conn.destAddr);
    if (!decoded || decoded.identity !== IDENTITY_YORE) {
      dbg("reject: invalid yore6 dest", conn.destAddr);
      await closeSending(conn.socket).catch(() => {});
      return;
    }
  }

  try {
    await facade.ensureNetwork?.();
  } catch {
    /* best-effort */
  }
  updateDnsCache(facade);

  let server: NinePServer | null = isYore6
    ? null
    : createNinePServer({ vfs: createNeighborsNinePVfs(facade), msize: 512 * 1024 });

  // For yore6 connections, if a unique peer already matches destAddr we can
  // pre-bind it; otherwise wait for Tattach (which may carry an explicit
  // full 64-hex pubkey in `aname` verified against destAddr).
  let yore6PeerKey: string | null = isYore6 ? resolvePeerForYore6(facade, conn.destAddr) : null;
  if (yore6PeerKey) {
    conn.peerKey = yore6PeerKey;
    server = createNinePServer({
      vfs: createPeerNinePVfs(facade, yore6PeerKey),
      msize: 512 * 1024,
    });
  }

  // Fallback server for Tversion before Tattach when yore6PeerKey isn't bound yet.
  let negotiatedMsize = 65536;

  async function handleFrame(frame: Uint8Array): Promise<Uint8Array> {
    if (isYore6) {
      const msg = decode(frame);
      if (msg.type === P9.Tversion && !server) {
        negotiatedMsize = Math.min(msg.msize || 8192, 512 * 1024);
        const version = (msg.version || "").startsWith("9P2000.L") ? "9P2000.L" : "unknown";
        return encode({ type: P9.Rversion, tag: msg.tag, msize: negotiatedMsize, version });
      }
      if (msg.type === P9.Tattach) {
        const cleanAname = (msg.aname || "").replace(/^\/+/, "");
        const firstSeg = cleanAname.split("/")[0] ?? "";
        if (PUBKEY_RE.test(firstSeg)) {
          const requestedKey = firstSeg.toLowerCase();
          if (!matches(IDENTITY_YORE, requestedKey, conn.destAddr)) {
            dbg("reject: Tattach pubkey mismatches yore6 dest", requestedKey, conn.destAddr);
            return encode({ type: P9.Rlerror, tag: msg.tag, ecode: E.ACCES });
          }
          yore6PeerKey = requestedKey;
          conn.peerKey = requestedKey;
          server = createNinePServer({
            vfs: createPeerNinePVfs(facade, requestedKey),
            msize: negotiatedMsize,
          });
          // Strip the verified pubkey prefix from aname before handing to single-peer VFS.
          const rest = cleanAname.slice(firstSeg.length).replace(/^\/+/, "");
          const rewritten = encode({
            type: P9.Tattach,
            tag: msg.tag,
            fid: msg.fid,
            afid: msg.afid,
            uname: msg.uname,
            aname: rest ? `/${rest}` : "/",
            n_uname: msg.n_uname,
          });
          return server.handle(rewritten, 1);
        }
        // Re-check roster in case the peer announced after connect.
        if (!server) {
          yore6PeerKey = resolvePeerForYore6(facade, conn.destAddr);
          if (!yore6PeerKey) {
            dbg("reject: unresolved yore6 peer", conn.destAddr);
            return encode({ type: P9.Rlerror, tag: msg.tag, ecode: E.NOENT });
          }
          conn.peerKey = yore6PeerKey;
          server = createNinePServer({
            vfs: createPeerNinePVfs(facade, yore6PeerKey),
            msize: negotiatedMsize,
          });
        }
      }
      if (!server) {
        return encode({ type: P9.Rlerror, tag: msg.tag, ecode: E.NOENT });
      }
    }
    if (!server) {
      const msg = decode(frame);
      return encode({ type: P9.Rlerror, tag: msg.tag, ecode: E.IO });
    }
    return server.handle(frame, 1);
  }

  return new Promise<void>((resolve) => {
    const surface = connSurface(conn.socket);
    const queue: Uint8Array[] = [];
    let draining = false;
    let closed = false;
    const isClosed = () => closed;
    const finish = () => {
      if (closed) return;
      closed = true;
      resolve();
    };
    surface.onClose(finish);

    async function drain(): Promise<void> {
      if (draining) return;
      draining = true;
      try {
        while (!isClosed() && queue.length > 0) {
          const frame = queue.shift();
          if (!frame) break;
          let reply: Uint8Array;
          try {
            reply = await handleFrame(frame);
          } catch (err) {
            dbg("9p handle error:", err);
            surface.close();
            return;
          }
          if (isClosed()) return;
          surface.write(reply);
        }
      } finally {
        draining = false;
      }
    }

    const feed = createNinePFramer(
      (frame) => {
        queue.push(frame);
        void drain().catch((err: unknown) => {
          dbg("drain failed:", err);
          surface.close();
        });
      },
      (reason) => {
        dbg("framing error:", reason);
        surface.close();
      },
    );

    surface.onData(feed);
  });
}

export function listDnsNames(): { name: string; pubkey: string }[] {
  return dnsNamesCache;
}

const mod: ProxyModule = {
  handleConnection,
  listDnsNames,
};

export default mod;
