// Net-fs bootstrap. Called once at desktop init; wires the lobby up to
// the network state machine in js/network.js. Joins the cb-netfs room
// whenever the network is online; tears down cleanly when it isn't.
//
// Does NOT auto-dial. The user opens the network via Buddies / the
// network tray icon / or (the inviting path) by entering /Network in
// Filer — see ensureNetworkForBrowse() below for the lazy-dial helper
// that the netFS backend can call when /Network is first navigated.

import { getState, onChange as onNetworkChange, ensureOnline } from '../network/index.js';
import { invalidate as vfsInvalidate } from '../vfs/index.js';
import * as lobby from './lobby.js';
import * as host from './host.js';
import * as client from './client.js';

let booted = false;
let unsubLobby = null;
let unsubNetwork = null;
let pendingEnsure = null;

export async function start() {
  if (booted) return;
  booted = true;

  // Re-render /Network whenever the host roster changes.
  unsubLobby = lobby.onChange(() => vfsInvalidate('/Network'));

  // React to network up / down.
  unsubNetwork = onNetworkChange((next, prev) => {
    if (next === 'online' && prev !== 'online') startLobby().catch((e) => {
      console.warn('[net-fs] start lobby failed:', e);
    });
    if (prev === 'online' && next !== 'online') stopLobby();
  });

  if (getState() === 'online') {
    await startLobby();
  }
}

async function startLobby() {
  try {
    await lobby.start();
    host.start();
    client.start();
    // Roster may already have entries (peers' hellos arrive between
    // joinRoom and our first listener firing) — kick a re-render.
    vfsInvalidate('/Network');
  } catch (e) {
    console.error('[net-fs] bootstrap failed:', e);
  }
}

function stopLobby() {
  try { client.stop(); } catch {}
  try { host.stop(); } catch {}
  try { lobby.stop(); } catch {}
  vfsInvalidate('/Network');
}

// Lazy dial helper. The netFS backend calls this from `list('/')` and
// `stat('/')` so navigating into /Network triggers the network connect
// modal when offline. Idempotent and non-throwing — failures surface as
// an empty /Network listing, which is the right UX.
export function ensureNetworkForBrowse() {
  const state = getState();
  if (state === 'online' || state === 'connecting') return;
  if (pendingEnsure) return;
  pendingEnsure = ensureOnline()
    .catch(() => { /* user cancelled or dial failed */ })
    .finally(() => { pendingEnsure = null; });
}
