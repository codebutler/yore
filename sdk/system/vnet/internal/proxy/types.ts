// types.ts — manifest + module shapes for the yore6 proxy plugin seam.
// Leaf types only — no imports from apps or net-web.

import type { TcpConn } from "../services.ts";

/** Eager manifest field on AppManifest.proxy, or a system service's own
 *  declaration (system-proxies.ts). */
export interface ProxyManifest {
  /** Pubkey family for dest IPv6 (namespaces yore6-addr). */
  identity: string;
  /** The TCP ports it answers on. Only this computer and its guests reach one
   *  unless it says `neighbors: true`; then the plugin decides, by
   *  `ProxyConn.ownSide`, what another computer gets. */
  listen: { port: number; protocol: string; neighbors?: boolean }[];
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
  /** Whether this computer or a guest of its own connected, told by the
   *  sender's address; false for anyone else and when it cannot be told. */
  ownSide: boolean;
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
  neighbors: boolean;
  dnsZone?: string;
  /** Manifest module thunk (uncached). */
  thunk: () => Promise<ProxyModule>;
}
