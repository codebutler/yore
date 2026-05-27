// Net-web bootstrap. Called once at desktop init; wires the lobby up to
// the network state machine. Joins the cb-netweb room whenever the network
// is online (so you can discover and browse other people's servers even
// when you're not serving your own), and re-announces presence when your
// site config changes. Tears down cleanly when the network goes away.
//
// Does NOT auto-dial. Surf calls ensureNetworkForBrowse() when it opens so
// entering the app brings the network up the same way navigating /Network
// does for file-sharing.

import { getState, ensureOnline, networkState } from '../network/index.js';
import { registerService, notifyServicesChanged } from '../app-registry.js';
import {
  getWebIdentity,
  isServingSync,
  setServingEnabled,
  servingEnabledProp,
  siteRootProp,
  siteNameProp,
} from './config.js';
import * as lobby from './lobby.js';
import * as host from './host.js';
import * as client from './client.js';

let booted = false;
let unsubNetwork = null;
let unsubEnabled = null;
let unsubRoot = null;
let unsubName = null;
let pendingEnsure = null;

// "Service active" = we have a site configured + serving on AND the
// network is up so peers could actually reach it.
function isWebActive() {
  return isServingSync() && getState() === 'online';
}

export async function start() {
  if (booted) return;
  booted = true;

  // Prime config + machine identity so isServingSync(), the Task Manager
  // row, and self-listing (getServers includes us) are accurate before the
  // first announce — and so loopback can recognize our own pubkey.
  await getWebIdentity().catch((e) => console.warn('[net-web] identity load failed:', e));

  registerService('web-server', {
    label: 'Web Server',
    isActive: isWebActive,
    quit: () => setServingEnabled(false),
  });

  unsubNetwork = networkState.on((next, prev) => {
    if (prev === undefined) return;
    if (next === 'online' && prev !== 'online') {
      startAll().catch((e) => console.warn('[net-web] start failed:', e));
    }
    if (prev === 'online' && next !== 'online') stopAll();
  });

  // Re-announce + refresh the service row whenever the site config changes.
  const onConfigChange = (_v, prev) => {
    if (prev === undefined) return;
    notifyServicesChanged();
    if (lobby.isStarted()) lobby.broadcastHello();
  };
  unsubEnabled = servingEnabledProp.on(onConfigChange);
  unsubRoot = siteRootProp.on(onConfigChange);
  unsubName = siteNameProp.on(onConfigChange);

  if (getState() === 'online') await startAll();
}

async function startAll() {
  try {
    await lobby.start();
    host.start();
    client.start();
    notifyServicesChanged();
  } catch (e) {
    console.error('[net-web] bootstrap failed:', e);
  }
}

function stopAll() {
  try { client.stop(); } catch {}
  try { host.stop(); } catch {}
  try { lobby.stop(); } catch {}
  notifyServicesChanged();
}

// Lazy dial helper — Surf calls this on open so the network connect modal
// appears when offline. Idempotent and non-throwing.
export function ensureNetworkForBrowse() {
  const state = getState();
  if (state === 'online' || state === 'connecting') return;
  if (pendingEnsure) return;
  pendingEnsure = ensureOnline()
    .catch(() => { /* user cancelled or dial failed */ })
    .finally(() => { pendingEnsure = null; });
}
