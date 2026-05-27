// Public façade for the net-web subsystem, consumed by the Surf app.
// Surf reads the live server roster for its sidebar, resolves a hostname
// typed in the URL bar to a peer, and fetches site info / pages.
//
// "Self" is surfaced here too: when you're serving, your own machine shows
// up in getServers()/resolveHost() like any other server (flagged isSelf),
// and fetches to your own pubkey loop back to the local host (client.js).
// So Surf navigates surf://<host>/ uniformly — it never special-cases its
// own hostname.
//
// The host/lobby/client wiring is owned by bootstrap.js (an always-on
// service, like net-fs); this module is the read surface apps use.

import * as client from "./client.js";
import { getRoster, TOPIC_ROSTER_CHANGED } from "./lobby.js";
import { on as busOn } from "../bus.js";
import { getIdentitySync } from "../net-fs/identity.js";
import { isServingSync, siteNameProp, servingEnabledProp, siteRootProp } from "./config.js";

export { TOPIC_ROSTER_CHANGED };
// Re-exported so apps have a single net-web import surface; the lazy
// network-dial helper lives in bootstrap.js.
export { ensureNetworkForBrowse } from "./bootstrap.js";

// Our own machine as a server entry, or null when we're not serving (no
// site root, or serving disabled) / before identity has loaded.
function selfServer() {
  if (!isServingSync()) return null;
  const id = getIdentitySync();
  if (!id) return null;
  return {
    hostname: id.hostname,
    pubkey: id.pubkey,
    siteName: siteNameProp.get() || id.hostname,
    isSelf: true,
  };
}

// Discovered servers — self (if serving) first, then peers. Callers sort.
export function getServers() {
  const me = selfServer();
  const peers = getRoster().map((p) => ({
    hostname: p.hostname,
    pubkey: p.pubkey,
    siteName: p.siteName || p.hostname,
    isSelf: false,
  }));
  return me ? [me, ...peers] : peers;
}

// Fires on roster changes AND on local site-config changes (so your own
// "My Site" entry appears/updates live when you create a site, rename it,
// or toggle serving).
export function onServersChanged(fn) {
  const unsubs = [
    busOn(TOPIC_ROSTER_CHANGED, fn),
    servingEnabledProp.on((_v, prev) => {
      if (prev !== undefined) fn();
    }),
    siteRootProp.on((_v, prev) => {
      if (prev !== undefined) fn();
    }),
    siteNameProp.on((_v, prev) => {
      if (prev !== undefined) fn();
    }),
  ];
  return () => {
    for (const u of unsubs) {
      try {
        if (u) u();
      } catch {}
    }
  };
}

// URL hostnames are case-folded by the URL parser; our hostnames are all
// caps, so match case-insensitively. Resolves self too. Returns pubkey/null.
export function resolveHost(hostname) {
  const want = String(hostname || "").toUpperCase();
  const me = selfServer();
  if (me && me.hostname.toUpperCase() === want) return me.pubkey;
  const peer = getRoster().find((p) => String(p.hostname).toUpperCase() === want);
  return peer ? peer.pubkey : null;
}

export function hostnameFor(pubkey) {
  const id = getIdentitySync();
  if (id && id.pubkey === pubkey) return id.hostname;
  const peer = getRoster().find((p) => p.pubkey === pubkey);
  return peer ? peer.hostname : null;
}

export async function fetchInfo(pubkey) {
  return client.info(pubkey);
}

export async function fetchPage(pubkey, path, query) {
  return client.get(pubkey, path, query);
}
