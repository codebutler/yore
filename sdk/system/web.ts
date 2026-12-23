// Public façade for the net-web subsystem, consumed by the Surf app.
// Surf reads the live server roster for its sidebar, resolves a pubkey (or a
// typed hostname) to a peer, and fetches pages.
//
// A peer's pubkey is the address (Surf's yore://<pubkey>/ scheme); the
// hostname is just a display label. "Self" is surfaced here too — your own
// machine always appears (flagged isSelf), and fetches to your own pubkey
// loop back to the local host (client.js → SELF), so Surf navigates by
// pubkey uniformly and never special-cases itself.
//
// The host/lobby/client wiring is owned by bootstrap.js (an always-on
// service, like net-fs); this module is the read surface apps use.

import * as client from "./web/internal/client.ts";
import { getRoster, getActions, TOPIC_ROSTER_CHANGED, TOPIC_READY } from "./web/internal/lobby.ts";
import { on as busOn } from "./bus.ts";
import { getIdentitySync } from "./neighbors/identity.ts";
import { isNamed } from "./neighbors/internal/peer-names.ts";
import { getServingEnabledSync } from "./web/config.ts";
import { listProxyBindings } from "./vnet/internal/proxy/registry.ts";
import { siteLabel, type AdvertisedPort } from "./web/protocol.ts";

export { siteLabel, type AdvertisedPort };

export { TOPIC_ROSTER_CHANGED };

// Our own serving switch (sync) — Surf shows a real "sharing off" state.
export function isServingSync() {
  return getServingEnabledSync();
}

// True once the room is joined and request/response handlers are wired, so a
// fetch can actually reach a peer (or loop back to self).
export function isReady() {
  return getActions() != null;
}

// Fires when the web becomes reachable (room joined) or the roster changes
// (a peer appeared) — Surf retries a pending load on either.
export function onReady(fn: () => void) {
  const u1 = busOn(TOPIC_READY, fn);
  const u2 = busOn(TOPIC_ROSTER_CHANGED, fn);
  return () => {
    u1();
    u2();
  };
}
// Re-exported so apps have a single net-web import surface; the lazy
// network-dial helper lives in bootstrap.js.
export { ensureNetworkForBrowse } from "./web/internal/bootstrap.ts";

// Our own machine as a server entry (every machine serves its one
// auto-created site), or null before the identity has loaded.
function selfServer() {
  const id = getIdentitySync();
  if (!id) return null;
  const ports: AdvertisedPort[] = listProxyBindings().map((b) => ({
    port: b.port,
    protocol: b.protocol,
    ...(b.dnsZone ? { zone: b.dnsZone } : {}),
  }));
  return { hostname: id.hostname, pubkey: id.pubkey, isSelf: true, ports };
}

// Discovered servers — self first, then peers. Callers sort, and list each under
// its siteLabel: a site nothing proves yet has no hostname.
export function getServers() {
  const me = selfServer();
  // One row a key: a named site before one that only says it has the key.
  const byKey = new Map<string, ReturnType<typeof getRoster>[number]>();
  for (const peer of getRoster())
    if (peer.pubkey !== me?.pubkey && (peer.hostname || !byKey.has(peer.pubkey)))
      byKey.set(peer.pubkey, peer);
  const peers = [...byKey.values()].map((p) => ({
    hostname: p.hostname,
    pubkey: p.pubkey,
    isSelf: false,
    ports: p.ports,
  }));
  return me ? [me, ...peers] : peers;
}

export function onServersChanged(fn: () => void) {
  return busOn(TOPIC_ROSTER_CHANGED, fn);
}

// Resolve a yore:// authority to a pubkey. Pubkey match is exact and
// collision-free (the sidebar always navigates by pubkey); a bare hostname
// typed by hand is accepted as a case-insensitive fallback.
export function resolveHost(addr: string) {
  const a = addr || "";
  const me = getIdentitySync();
  if (me && a === me.pubkey) return me.pubkey;
  const byKey = getRoster().find((p) => p.pubkey === a);
  if (byKey) return byKey.pubkey;
  if (me && isNamed(me.hostname, a)) return me.pubkey;
  const peer = getRoster().find((p) => isNamed(p.hostname, a));
  return peer ? peer.pubkey : null;
}

// Display label for a pubkey: the hostname from the roster (or our own).
// Returns null when unknown.
export function hostnameFor(pubkey: string) {
  const id = getIdentitySync();
  if (id && id.pubkey === pubkey) return id.hostname;
  const peer = getRoster().find((p) => p.pubkey === pubkey && p.hostname);
  return peer?.hostname || null;
}

export async function fetchInfo(pubkey: string) {
  return client.info(pubkey);
}

export async function fetchPage(pubkey: string, path: string, query: Record<string, string>) {
  return client.get(pubkey, path, query);
}

export async function fetchPost(
  pubkey: string,
  path: string,
  body: Record<string, string>,
  query: Record<string, string> = {},
) {
  return client.post(pubkey, path, body, query);
}

export function fetchHead(pubkey: string, path: string) {
  return client.head(pubkey, path);
}
