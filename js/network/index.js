// System-wide P2P network service. Owns the Trystero singleton, the
// WebRTC capability probe, the tray icon that shows connection state,
// and the dial-up modal that pops automatically when an app calls
// ensureOnline() while offline.
//
// The dial-up metaphor: any app that wants the network awaits
// ensureOnline(). If we're offline, the modal opens and runs the
// connect sequence (Trystero load → WebRTC probe). Once online, all
// pending ensureOnline() calls resolve and apps can call getTrystero()
// to access the shared module for joinRoom().
//
// State transitions fire onChange() listeners so apps can react to
// disconnects (Buddies signs off, Paint share leaves the board).
//
// Modeled on screensaver-orchestrator.js: singleton service initialized
// once from main.js, exports a small public API, manages its own state.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { add as addTray, update as updateTray } from '../taskbar/tray.js';
import { mountApp } from '../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../window-actions.js';
import { loadTemplate } from '../template-loader.js';
import { openContextMenu } from '../context-menu.js';
import { dialHandshake, connectChime, hangupTone } from './sounds.js';
import { property as busProperty } from '../bus.js';

// ── State ───────────────────────────────────────────────────────────────

// Connection state lives on the bus as a property. Subscribers use
// stateProp.on((next, prev) => …) and call stateProp.get() to read.
// Local code in this module keeps a `state` mirror so existing comparison
// sites (`if (state === 'online')`) read naturally — the mirror is kept
// in lockstep by setState.
export const TOPIC_NETWORK_STATE = 'cb.network.state';
export const networkState = busProperty(TOPIC_NETWORK_STATE, 'offline');
const stateProp = networkState; // local alias — keeps the diff small below
let state = stateProp.get();

let lastError = null;
let connectPromise = null; // in-flight Promise resolved on 'online' / rejected on 'error' or cancel
let connectResolve = null;
let connectReject = null;

let trysteroMod = null;

function setState(next, { error = null } = {}) {
  if (state === next) return;
  state = next;
  lastError = error;
  stateProp.set(next);  // fires subscribers with (next, prev)
  updateTrayForState();
  updateModalForState();
}

export function getState() { return state; }

export function getTrystero() {
  if (!trysteroMod) throw new Error('network: not online — call ensureOnline() first');
  return trysteroMod;
}

// ── Trystero CDN loader (moved from js/apps/buddies/net.js) ─────────────
// `@trystero-p2p/torrent` is the maintained successor to the deprecated
// `trystero/torrent` subpath. BitTorrent WebSocket trackers for
// signaling, WebRTC for data.
let trysteroLoadPromise = null;
function loadTrystero() {
  if (trysteroLoadPromise) return trysteroLoadPromise;
  const candidates = [
    'https://esm.sh/@trystero-p2p/torrent',
    'https://cdn.jsdelivr.net/npm/@trystero-p2p/torrent/+esm',
  ];
  trysteroLoadPromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const m = await import(/* @vite-ignore */ url);
        if (typeof m.joinRoom !== 'function') {
          throw new Error('module loaded but no joinRoom export');
        }
        console.log('[network] loaded trystero from', url);
        return m;
      } catch (e) {
        console.warn('[network] failed to load trystero from', url, e);
        lastErr = e;
      }
    }
    throw lastErr || new Error('all-cdns-failed');
  })();
  return trysteroLoadPromise;
}

// ── WebRTC probe (moved from js/apps/buddies/net.js) ────────────────────
// Hit several public STUN servers so a single slow/rate-limited one
// doesn't make the probe spuriously fail. Whichever answers first wins.
const STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
  'stun:global.stun.twilio.com:3478',
];

function probeOnce(timeoutMs) {
  return new Promise((resolve) => {
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: STUN_URLS.map(u => ({ urls: u })) });
    } catch (e) {
      resolve({ ok: false, reason: 'rtcpc-construct-failed', error: e });
      return;
    }
    let done = false;
    const candidates = [];
    const finish = (ok, reason) => {
      if (done) return;
      done = true;
      try { pc.close(); } catch {}
      resolve({ ok, reason, candidates });
    };
    pc.onicecandidate = (e) => {
      const c = e.candidate;
      if (!c) return;
      const s = c.candidate || '';
      candidates.push(s);
      if (s.includes(' typ srflx ')) finish(true, 'srflx-seen');
    };
    pc.createDataChannel('probe');
    pc.createOffer().then(o => pc.setLocalDescription(o))
      .catch((err) => finish(false, 'createOffer-failed: ' + err?.message));
    setTimeout(() => finish(false, 'timeout'), timeoutMs);
  });
}

async function probeWebrtc({ timeoutMs = 5000, attempts = 2 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const result = await probeOnce(timeoutMs);
    console.log('[network] WebRTC probe attempt', i + 1, '→', result.ok ? 'ok' : 'failed', '·', result.reason, '·', (result.candidates || []).length, 'candidates');
    if (result.ok) return true;
    if (i < attempts - 1) await new Promise(r => setTimeout(r, 400));
  }
  return false;
}

// Tracker reachability probe. Joins a throwaway room with our own
// internal appId + random slug to trigger Trystero's tracker handshakes
// (sockets only open on first joinRoom), then waits for at least one
// socket to reach OPEN state. Leaves the room as soon as we've seen
// reachability — no peers, just trackers. Random unguessable slug means
// the probe room is effectively private.
async function probeTrackers(trystero, { timeoutMs = 4000 } = {}) {
  if (typeof trystero.getRelaySockets !== 'function') return true; // can't introspect — assume ok
  const slug = 'probe-' + Math.random().toString(36).slice(2, 12);
  let probeRoom;
  try {
    probeRoom = trystero.joinRoom({ appId: 'cb-net-probe' }, slug);
  } catch (e) {
    console.warn('[network] tracker probe joinRoom threw:', e);
    return false;
  }
  try {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const sockets = trystero.getRelaySockets() || {};
      for (const ws of Object.values(sockets)) {
        if (ws && ws.readyState === 1) {
          console.log('[network] tracker reachable after', Date.now() - start, 'ms');
          return true;
        }
      }
      await new Promise(r => setTimeout(r, 100));
    }
    console.warn('[network] no tracker reached OPEN within', timeoutMs, 'ms');
    return false;
  } finally {
    try { probeRoom.leave(); } catch {}
  }
}

// ── Connect sequence ────────────────────────────────────────────────────

let cancelRequested = false;

// Each phase awaits BOTH its real work AND a floor delay, so the
// dial-up never blows past in 200ms even when the network is fast.
// The goal is the old-school dial-up feel: discrete, slightly-suspenseful
// beats with the modem squealing in the background.
const PHASE_FLOOR_MS = {
  init:      900,
  dial:     1800,  // covers the bulk of the handshake sound
  relay:    1200,
  probe:    1100,
  trackers: 1100,
  verify:    600,
  connected: 1100, // pause on "Connected!" so the chime lands
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
// Runs `work` and a min-duration timer in parallel; resolves when both are done.
async function withFloor(ms, work) {
  const [result] = await Promise.all([work, sleep(ms)]);
  return result;
}

async function runConnect() {
  cancelRequested = false;

  setStatus('Initializing modem…');
  setProgress(0.05);
  await sleep(PHASE_FLOOR_MS.init);
  if (cancelRequested) return cancelledConnect();

  setStatus('Dialing…');
  setProgress(0.2);
  dialHandshake();
  let trystero;
  try {
    trystero = await withFloor(PHASE_FLOOR_MS.dial, loadTrystero());
  } catch (e) {
    return failConnect('trystero-load-failed', 'Could not load the chat library.');
  }
  if (cancelRequested) return cancelledConnect();

  setStatus('Negotiating with relay…');
  setProgress(0.5);
  await sleep(PHASE_FLOOR_MS.relay);
  if (cancelRequested) return cancelledConnect();

  setStatus('Probing WebRTC…');
  setProgress(0.65);
  const webrtcOk = await withFloor(PHASE_FLOOR_MS.probe, probeWebrtc());
  if (cancelRequested) return cancelledConnect();
  if (!webrtcOk) {
    return failConnect('webrtc-blocked', 'WebRTC is blocked. Chat requires UDP traffic, which appears blocked on this network.');
  }

  setStatus('Reaching trackers…');
  setProgress(0.85);
  const trackerOk = await withFloor(PHASE_FLOOR_MS.trackers, probeTrackers(trystero));
  if (cancelRequested) return cancelledConnect();
  if (!trackerOk) {
    return failConnect('trackers-unreachable', 'Could not reach any chat tracker. The network is unreachable from here.');
  }

  setStatus('Verifying connection…');
  setProgress(0.95);
  await sleep(PHASE_FLOOR_MS.verify);
  if (cancelRequested) return cancelledConnect();

  trysteroMod = trystero;
  setStatus('Connected!');
  setProgress(1);
  connectChime();
  setState('online');
  const resolve = connectResolve;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (resolve) resolve();

  // Hold on "Connected!" so the chime lands and the user sees success.
  setTimeout(() => {
    if (state === 'online') hideModal();
  }, PHASE_FLOOR_MS.connected);
}

function failConnect(code, message) {
  setStatus('');
  setProgress(0);
  // Land in offline (same as a clean hangup) but stash the error so the
  // modal can show "Last attempt failed: …" + a Retry button. No
  // separate `error` state — the icon doesn't need to differentiate
  // "user hung up" from "dial failed."
  setState('offline', { error: { code, message } });
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(Object.assign(new Error(code), { code }));
}

function cancelledConnect() {
  trysteroLoadPromise = null; // allow a fresh attempt
  // Keep the modal open. setState('offline') flips the buttons back to
  // Connect so the user can immediately re-dial; closing the modal out
  // from under them after they click Cancel feels jumpy.
  setState('offline');
  const reject = connectReject;
  connectPromise = null;
  connectResolve = null;
  connectReject = null;
  if (reject) reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
}

export async function ensureOnline() {
  if (state === 'online') return;
  if (state === 'connecting') return connectPromise;

  // Build the promise consumers will await.
  connectPromise = new Promise((resolve, reject) => {
    connectResolve = resolve;
    connectReject = reject;
  });
  setState('connecting');
  showModal();
  // Fire-and-forget the connect sequence; consumers await connectPromise.
  runConnect().catch(e => console.error('[network] connect threw:', e));
  return connectPromise;
}

export async function disconnect() {
  if (state === 'offline') return;
  // Mid-connect: behave like Cancel.
  if (state === 'connecting') {
    cancelRequested = true;
    return;
  }
  hangupTone();
  trysteroMod = null;
  trysteroLoadPromise = null;
  setState('offline');
}

// XP-style "two screens flashing" activity indicator. Callers (network
// action wrappers) call this when data moves; the tray glyph briefly
// flashes. Throttled to one flash per 100ms so bursty activity (cursor
// pulses, broadcast storms) doesn't strobe.
let lastFlashTs = 0;
const FLASH_THROTTLE_MS = 100;
export function noteActivity(/** @type {string} */ _direction) {
  if (state !== 'online') return;
  const now = Date.now();
  if (now - lastFlashTs < FLASH_THROTTLE_MS) return;
  lastFlashTs = now;
  const glyph = /** @type {HTMLElement | null} */ (document.querySelector(`cb-tray-icon[data-id="${TRAY_ID}"] .cb-tray-glyph`));
  if (!glyph) return;
  glyph.classList.remove('is-active');
  // Force a reflow so re-adding the class restarts the animation
  // (re-fires even when bursts arrive faster than 100ms apart).
  void glyph.offsetWidth;
  glyph.classList.add('is-active');
}

// ── Tray icon ───────────────────────────────────────────────────────────

const TRAY_ID = 'network';
const GLYPH_PER_STATE = {
  offline:    { icon: 'px-modem',             attention: false },
  connecting: { icon: 'px-modem',             attention: false },
  online:     { icon: 'px-cellular-signal-3', attention: false },
};
const LABEL_PER_STATE = {
  offline:    'Network — offline',
  connecting: 'Network — connecting…',
  online:     'Network — online',
};

function updateTrayForState() {
  const cfg = GLYPH_PER_STATE[state];
  updateTray(TRAY_ID, {
    icon: cfg.icon,
    attention: cfg.attention,
    label: LABEL_PER_STATE[state],
  });
}

function trayClick() {
  // Toggle: if the modal is open, close it; otherwise show it. Manual
  // tray click never auto-dials — Connect (in the modal) does that
  // explicitly; ensureOnline() from apps is the only other dial path.
  if (modalWin && !modalWin.classList.contains('minimized')) {
    hideModal();
  } else {
    showModal();
  }
}

function trayContext(e) {
  const items = [];
  if (state === 'online') {
    items.push({ label: 'Disconnect', action: () => disconnect() });
  } else if (state === 'connecting') {
    items.push({ label: 'Cancel', action: () => { cancelRequested = true; } });
  } else {
    items.push({ label: 'Connect…', action: () => ensureOnline().catch(() => {}) });
  }
  items.push({ label: 'Status…', action: () => showModal() });
  openContextMenu(e.clientX, e.clientY, items);
}

// ── Dial-up modal ───────────────────────────────────────────────────────

let modalWin = null;
let modalEls = null;

async function ensureModal() {
  if (modalWin) return modalWin;
  modalWin = await mountApp({
    app: 'network',
    title: 'Network',
    minimized: true,
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    body: () => loadTemplate('js/network/template.html', 'tpl-network-dialup'),
  });
  modalEls = {
    status:   modalWin.querySelector('.cb-network-status'),
    progress: modalWin.querySelector('.cb-network-progress-bar'),
    error:    modalWin.querySelector('.cb-network-error'),
    connect:  modalWin.querySelector('.cb-network-connect'),
    cancel:   modalWin.querySelector('.cb-network-cancel'),
    retry:    modalWin.querySelector('.cb-network-retry'),
    disconnect: modalWin.querySelector('.cb-network-disconnect'),
  };
  modalEls.connect.addEventListener('click', () => ensureOnline().catch(() => {}));
  modalEls.retry.addEventListener('click',   () => ensureOnline().catch(() => {}));
  modalEls.cancel.addEventListener('click',  () => { cancelRequested = true; });
  modalEls.disconnect.addEventListener('click', () => disconnect());
  updateModalForState();
  return modalWin;
}

let hasCentered = false;
async function showModal() {
  await ensureModal();
  updateModalForState();
  showWindowGroup(modalWin);
  if (!hasCentered) {
    hasCentered = true;
    // Defer one frame so showWindowGroup's layout has settled and
    // getBoundingClientRect returns the real dimensions. After this
    // first center the window stays wherever the user / window
    // manager put it — opening it again won't recenter.
    requestAnimationFrame(centerModal);
  }
}

function hideModal() {
  if (modalWin) hideWindowGroup(modalWin);
}

// Snap to viewport center. Run while the window is still minimized so
// the user doesn't see a frame at the cascade position before it
// re-centers. The window has fixed size (noResize) so its rect is
// stable after mount; measure once and place.
function centerModal() {
  if (!modalWin) return;
  const r = modalWin.getBoundingClientRect();
  // Fall back to a reasonable size if measurement returns 0 (window
  // still minimized + display:none). The template body is ~260px wide;
  // height settles around 280px.
  const w = r.width  || 260;
  const h = r.height || 280;
  const left = Math.max(0, Math.round((window.innerWidth  - w) / 2));
  const top  = Math.max(0, Math.round((window.innerHeight - h) / 2));
  modalWin.style.left = left + 'px';
  modalWin.style.top  = top + 'px';
}

function setStatus(text) {
  if (!modalEls) return;
  modalEls.status.textContent = text || '';
}

function setProgress(frac) {
  if (!modalEls) return;
  modalEls.progress.style.width = Math.round(frac * 100) + '%';
}

function updateModalForState() {
  if (!modalEls) return;
  const hasLastError = state === 'offline' && lastError;
  // Visibility per button per state. Retry replaces Connect when the
  // previous dial failed; they do the same thing but the label tells
  // the user "you've been here before."
  modalEls.connect.hidden    = state !== 'offline' || hasLastError;
  modalEls.retry.hidden      = !hasLastError;
  modalEls.cancel.hidden     = state !== 'connecting';
  modalEls.disconnect.hidden = state !== 'online';
  // Status text + error banner per state
  if (state === 'offline') {
    setProgress(0);
    if (hasLastError) {
      setStatus('');
      modalEls.error.hidden = false;
      modalEls.error.textContent = 'Last attempt failed: ' + (lastError.message || lastError.code || 'unknown error');
    } else {
      setStatus('Not connected.');
      modalEls.error.hidden = true;
    }
  } else if (state === 'online') {
    setStatus('Connected.');
    setProgress(1);
    modalEls.error.hidden = true;
  }
  // connecting state: status/progress are driven by runConnect()
}

// ── Boot ────────────────────────────────────────────────────────────────

export function initNetwork() {
  addTray({
    id: TRAY_ID,
    label: LABEL_PER_STATE.offline,
    icon: GLYPH_PER_STATE.offline.icon,
    onClick: trayClick,
    onContextMenu: trayContext,
  });
}
