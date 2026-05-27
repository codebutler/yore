// Public façade for the net-web subsystem, consumed by the Surf app.
// Surf reads the live server roster for its sidebar, resolves a hostname
// typed in the URL bar to a peer, and fetches site info / pages.
//
// The host/lobby/client wiring is owned by bootstrap.js (an always-on
// service, like net-fs); this module is the read surface apps use.

import * as client from './client.js';
import { getRoster, TOPIC_ROSTER_CHANGED } from './lobby.js';
import { on as busOn } from '../bus.js';

export { TOPIC_ROSTER_CHANGED };
// Re-exported so apps have a single net-web import surface; the lazy
// network-dial helper lives in bootstrap.js.
export { ensureNetworkForBrowse } from './bootstrap.js';

// Discovered servers, newest-named first is not guaranteed — callers sort.
export function getServers() {
  return getRoster().map((p) => ({
    hostname: p.hostname,
    pubkey: p.pubkey,
    siteName: p.siteName || p.hostname,
  }));
}

export function onServersChanged(fn) {
  return busOn(TOPIC_ROSTER_CHANGED, fn);
}

// URL hostnames are case-folded by the URL parser; our hostnames are all
// caps, so match case-insensitively. Returns the peer's pubkey or null.
export function resolveHost(hostname) {
  const want = String(hostname || '').toUpperCase();
  const peer = getRoster().find((p) => String(p.hostname).toUpperCase() === want);
  return peer ? peer.pubkey : null;
}

export function hostnameFor(pubkey) {
  const peer = getRoster().find((p) => p.pubkey === pubkey);
  return peer ? peer.hostname : null;
}

export async function fetchInfo(pubkey) {
  return client.info(pubkey);
}

export async function fetchPage(pubkey, path, query) {
  return client.get(pubkey, path, query);
}
