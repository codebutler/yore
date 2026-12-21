// types.ts — manifest + module shapes for the yore6 proxy plugin seam.
// Leaf types only — no imports from apps or net-web.

import type { TcpConn } from "../services.ts";

/** Eager manifest field on AppManifest.proxy, or a system service's own
 *  declaration (system-proxies.ts). */
export interface ProxyManifest {
  /** Pubkey family for dest IPv6 (namespaces yore6-addr). */
  identity: string;
  /** Guest-facing TCP ports under the yore6 prefix. */
  listen: { port: number; protocol: string }[];
  /** Optional DNS zone (e.g. "yore.internal"). */
  dns?: { zone: string };
  /**
   * Lazy load — must work without create()/opening a window.
   * Same rule as scripting: leaf-safe at module load.
   */
  module: () => Promise<ProxyModule>;
}

/** One accepted guest connection handed to a plugin. */
export interface ProxyConn {
  /** Full peer pubkey (from DNS label or verified against dest v6). */
  peerKey: string;
  port: number;
  protocol: string;
  /** Dest IPv6 text the guest connected to. */
  destAddr: string;
  /** Verified TLS SNI hostname when terminated over TLS (e.g. port 443). */
  tlsSni?: string;
  socket: TcpConn;
}

export interface ProxyModule {
  handleConnection(conn: ProxyConn): Promise<void>;
  /** Optional Settings / share-sheet labels (`name-<fullkey>`). */
  listDnsNames?(): { name: string; pubkey: string }[];
  onDnsNamesChanged?(fn: () => void): () => void;
}

/** One row in the port → plugin table. */
export interface ProxyBinding {
  /** Who declared it: an app id, or a system service id ("yorepost"). */
  owner: string;
  identity: string;
  port: number;
  protocol: string;
  dnsZone?: string;
  /** Manifest module thunk (uncached). */
  thunk: () => Promise<ProxyModule>;
}
