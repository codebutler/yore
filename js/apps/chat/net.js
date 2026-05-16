// Trystero wiring. Lobby room + per-chat-room joins, action setup, and
// the sign-on connectivity pre-checks (relay subscription, WebRTC STUN).

import { current as currentIdentity, loadOrCreate as loadIdentity } from '../../identity.js';
import { sign, verify, newMsgId } from './protocol.js';
import { log, dbg, warn, payloadSize } from './debug.js';

// We use Trystero's torrent strategy (BitTorrent WebSocket trackers for
// signaling) rather than nostr. Nostr relays we tried were aggressive
// about rate-limiting our publish events ("you are noting too much").
// Torrent trackers don't have that constraint and the data layer is
// still WebRTC either way.
let TrysteroPromise = null;
function getTrystero() {
  if (TrysteroPromise) return TrysteroPromise;
  // The `trystero/torrent` subpath is deprecated; the new package is
  // `@trystero-p2p/torrent`. Verified via esm.sh: it exports joinRoom
  // and selfId, uses BitTorrent WebSocket trackers for signaling
  // (defaultRelayUrls etc.), WebRTC for data.
  const candidates = [
    'https://esm.sh/@trystero-p2p/torrent',
    'https://cdn.jsdelivr.net/npm/@trystero-p2p/torrent/+esm',
  ];
  TrysteroPromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const m = await import(/* @vite-ignore */ url);
        if (typeof m.joinRoom !== 'function') {
          throw new Error('module loaded but no joinRoom export');
        }
        console.log('[Buddies] loaded trystero from', url);
        return m;
      } catch (e) {
        console.warn('[Buddies] failed to load trystero from', url, e);
        lastErr = e;
      }
    }
    throw lastErr || new Error('all-cdns-failed');
  })();
  return TrysteroPromise;
}

const LOBBY_ID = 'cb-talk-lobby';
const ROOM_PREFIX = 'cb-talk-room-';
const APP_ID = 'cb-talk';

let lobby = null;
let lobbyActions = null;
const joinedRooms = new Map(); // slug -> { room, actions, listeners }
let signOnStartedAt = 0;
function dt() {
  return signOnStartedAt ? '+' + ((Date.now() - signOnStartedAt) / 1000).toFixed(2) + 's' : '?';
}

// Hit several public STUN servers so a single slow/rate-limited one
// doesn't make the probe spuriously fail. The browser uses whichever
// answers first.
const STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
  'stun:global.stun.twilio.com:3478',
];

// Probe: open a transient RTCPeerConnection, gather ICE candidates,
// resolve true iff we observe at least one server-reflexive candidate
// (proves UDP outbound + STUN reachability). Single attempt; the caller
// retries on failure.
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
      if (!c) return; // null means gathering complete
      const s = c.candidate || '';
      candidates.push(s);
      if (s.includes(' typ srflx ')) finish(true, 'srflx-seen');
    };
    pc.createDataChannel('probe');
    pc.createOffer().then(o => pc.setLocalDescription(o)).catch((err) => finish(false, 'createOffer-failed: ' + err?.message));
    setTimeout(() => finish(false, 'timeout'), timeoutMs);
  });
}

// Public probe with auto-retry — the first attempt sometimes times out
// when the chosen STUN server is briefly slow. Retrying once usually
// succeeds. We log every attempt so we can see flakes in the wild.
export async function probeWebrtc({ timeoutMs = 5000, attempts = 2 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const result = await probeOnce(timeoutMs);
    log('WebRTC probe attempt', i + 1, '→', result.ok ? 'ok' : 'failed', '·', result.reason, '·', (result.candidates || []).length, 'candidates');
    if (result.ok) return true;
    // brief breath between attempts to let the network settle
    if (i < attempts - 1) await new Promise(r => setTimeout(r, 400));
  }
  return false;
}

// Try to load Trystero + identity, join the lobby, set up actions, and
// confirm we have WebRTC capability. The `onActionsReady` callback fires
// AS SOON AS the room is joined and actions are registered — caller
// should wire all their recv handlers there so we don't drop the first
// few presence broadcasts that arrive while we're still in the
// stabilization / probe window.
export async function signOn({ timeoutMs = 10000, onActionsReady } = {}) {
  signOnStartedAt = Date.now();
  log('signOn: starting', dt());
  let trystero;
  try {
    trystero = await getTrystero();
  } catch (e) {
    throw Object.assign(new Error('trystero-load-failed'), { code: 'trystero-load-failed' });
  }
  log('signOn: trystero loaded', dt());

  try {
    await loadIdentity();
  } catch (e) {
    throw Object.assign(new Error('storage-unavailable'), { code: 'storage-unavailable' });
  }

  let room;
  let trysteroMod = trystero;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID);
  } catch (e) {
    throw Object.assign(new Error('relays-unreachable'), { code: 'relays-unreachable' });
  }
  log('joined lobby room', LOBBY_ID, dt());
  logTrackerSnapshot(trysteroMod, 'post-join');
  startTrackerPoll(trysteroMod);
  startPeerSetPoll(room);

  // Register all actions immediately so recv handlers can be wired now,
  // before any peer broadcasts can be missed.
  lobby = room;
  lobbyActions = setupLobbyActions(room);
  log('actions registered:', Object.keys(lobbyActions).filter(k => k.startsWith('send')), dt());
  if (typeof onActionsReady === 'function') {
    try { onActionsReady(room, lobbyActions); }
    catch (e) { console.error('[Buddies] onActionsReady threw:', e); }
  }

  // Short stabilization window so any in-flight peer connections settle.
  // Peers connecting during this window already have a fully-wired recv
  // pipeline (above) so their presence broadcasts will be received.
  await new Promise(r => setTimeout(r, 1500));
  logTrackerSnapshot(trysteroMod, 'post-stabilize');

  // WebRTC capability probe.
  const webrtcOk = await probeWebrtc();
  log('WebRTC probe result:', webrtcOk ? 'ok' : 'BLOCKED');
  if (!webrtcOk) {
    try { room.leave(); } catch {}
    lobby = null;
    lobbyActions = null;
    stopTrackerPoll();
    throw Object.assign(new Error('webrtc-blocked'), { code: 'webrtc-blocked' });
  }

  return { room, actions: lobbyActions };
}

// Rejoin the lobby without going back through Sign On. Used by both the
// manual "Reconnect" button and the auto-retry-when-alone backstop. The
// onActionsReady callback re-wires presence + handlers on the new room
// — caller is responsible for stopping any state attached to the old
// room (heartbeat timers, watchers) before invoking this.
export async function rejoinLobby({ onActionsReady } = {}) {
  log('rejoin: leaving and re-joining lobby', LOBBY_ID);
  if (lobby) { try { lobby.leave(); } catch {} }
  lobby = null;
  lobbyActions = null;
  stopTrackerPoll();
  stopPeerSetPoll();

  const trystero = await getTrystero();
  let room;
  try {
    room = trystero.joinRoom({ appId: APP_ID }, LOBBY_ID);
  } catch (e) {
    throw Object.assign(new Error('relays-unreachable'), { code: 'relays-unreachable' });
  }
  log('rejoin: joined lobby room', LOBBY_ID);
  logTrackerSnapshot(trystero, 'post-rejoin');
  startTrackerPoll(trystero);
  startPeerSetPoll(room);

  lobby = room;
  lobbyActions = setupLobbyActions(room);
  if (typeof onActionsReady === 'function') {
    try { onActionsReady(room, lobbyActions); }
    catch (e) { console.error('[Buddies] onActionsReady threw:', e); }
  }
  return { room, actions: lobbyActions };
}

let trackerPollTimer = null;
function startTrackerPoll(trysteroMod) {
  stopTrackerPoll();
  trackerPollTimer = setInterval(() => logTrackerSnapshot(trysteroMod, 'periodic'), 15_000);
}
function stopTrackerPoll() {
  if (trackerPollTimer) { clearInterval(trackerPollTimer); trackerPollTimer = null; }
}

// Poll Trystero's peer set after sign-on so we can SEE when WebRTC data
// channels actually open, vs when our wire-level handlers fire. Stops
// itself after 60s — if peers haven't shown up by then, they're not
// coming via this set of trackers.
let peerSetPollTimer = null;
let peerSetPollStartedAt = 0;
const peerSetSeen = new Set();
function startPeerSetPoll(room) {
  stopPeerSetPoll();
  peerSetSeen.clear();
  peerSetPollStartedAt = Date.now();
  peerSetPollTimer = setInterval(() => {
    try {
      const peers = typeof room.getPeers === 'function' ? Object.keys(room.getPeers() || {}) : [];
      // Diff against last snapshot.
      const added = peers.filter(p => !peerSetSeen.has(p));
      const removed = [...peerSetSeen].filter(p => !peers.includes(p));
      if (added.length || removed.length) {
        log('peer-set change', dt(), { added, removed, total: peers.length });
      }
      peerSetSeen.clear();
      for (const p of peers) peerSetSeen.add(p);
      // After 60s, stop polling (logs would just repeat the same set).
      if (Date.now() - peerSetPollStartedAt > 60_000) stopPeerSetPoll();
    } catch (e) {
      warn('peer-set poll failed', e);
      stopPeerSetPoll();
    }
  }, 2000);
}
function stopPeerSetPoll() {
  if (peerSetPollTimer) { clearInterval(peerSetPollTimer); peerSetPollTimer = null; }
}

function logTrackerSnapshot(trysteroMod, when) {
  if (typeof trysteroMod.getRelaySockets !== 'function') {
    dbg('tracker-snapshot', when, '(getRelaySockets not available)');
    return;
  }
  try {
    const sockets = trysteroMod.getRelaySockets();
    const summary = {};
    for (const [url, ws] of Object.entries(sockets || {})) {
      const state = ws && typeof ws.readyState === 'number' ? READY_STATE[ws.readyState] : 'unknown';
      summary[url] = state;
    }
    log('tracker-snapshot', when, summary);
  } catch (e) {
    warn('tracker-snapshot failed:', e);
  }
}
const READY_STATE = { 0: 'CONNECTING', 1: 'OPEN', 2: 'CLOSING', 3: 'CLOSED' };

export function signOff() {
  if (lobby) {
    try { lobby.leave(); } catch {}
    lobby = null;
    lobbyActions = null;
  }
  for (const [, entry] of joinedRooms) {
    try { entry.room.leave(); } catch {}
  }
  joinedRooms.clear();
}

export function getLobby() { return lobby; }
export function getLobbyActions() { return lobbyActions; }

function setupLobbyActions(room) {
  const [sendPresence, recvPresence] = room.makeAction('presence');
  const [sendIm, recvIm] = room.makeAction('im');
  const [sendAck, recvAck] = room.makeAction('ack');
  const [sendRead, recvRead] = room.makeAction('read');
  const [sendInvite, recvInvite] = room.makeAction('invite');
  const [sendWarn, recvWarn] = room.makeAction('warn');
  const [sendTyping, recvTyping] = room.makeAction('typing');
  return {
    sendPresence: traceSend('presence', sendPresence),
    recvPresence: traceRecv('presence', recvPresence),
    sendIm:       traceSend('im',       sendIm),
    recvIm:       traceRecv('im',       recvIm),
    sendAck:      traceSend('ack',      sendAck),
    recvAck:      traceRecv('ack',      recvAck),
    sendRead:     traceSend('read',     sendRead),
    recvRead:     traceRecv('read',     recvRead),
    sendInvite:   traceSend('invite',   sendInvite),
    recvInvite:   traceRecv('invite',   recvInvite),
    sendWarn:     traceSend('warn',     sendWarn),
    recvWarn:     traceRecv('warn',     recvWarn),
    sendTyping:   traceSend('typing',   sendTyping),
    recvTyping:   traceRecv('typing',   recvTyping),
  };
}

// traceSend wraps Trystero's send fn so every outbound action lands in
// the log with target peerId and payload size. Critical for debugging
// "I sent it, did they receive it?" mysteries.
function traceSend(name, sendFn) {
  return function tracedSend(payload, target) {
    const size = payloadSize(payload);
    if (target) {
      dbg('→ send', name, 'to', target, '(' + size + 'b)');
    } else {
      dbg('→ send', name, '(broadcast,', size + 'b)');
    }
    return sendFn(payload, target);
  };
}

// traceRecv wraps Trystero's recv-handler-setter so we log the raw
// arrival event before any business logic runs. Lets us tell apart
// "data didn't arrive" from "data arrived but failed verification."
function traceRecv(name, recvFn) {
  return function tracedRecv(handler) {
    return recvFn((payload, peerId, metadata) => {
      const size = payloadSize(payload);
      dbg('← recv', name, 'from', peerId, '(' + size + 'b)', dt());
      return handler(payload, peerId, metadata);
    });
  };
}

// Join (or rejoin) a chat room. Returns the room handle + action senders.
export async function joinChatRoom(slug) {
  if (joinedRooms.has(slug)) return joinedRooms.get(slug);
  const trystero = await getTrystero();
  const room = trystero.joinRoom({ appId: APP_ID }, ROOM_PREFIX + slug);
  console.log('[Buddies] joined room', slug);
  const [sendChat, recvChat] = room.makeAction('chat');
  const [sendPresence, recvPresence] = room.makeAction('presence');
  const [sendTopic, recvTopic] = room.makeAction('topic');
  const [sendKick, recvKick] = room.makeAction('kick');
  const [sendBackfillReq, recvBackfillReq] = room.makeAction('bfReq');
  const [sendBackfillResp, recvBackfillResp] = room.makeAction('bfResp');
  const [sendRoomMeta, recvRoomMeta] = room.makeAction('rmeta');
  const entry = {
    slug,
    room,
    actions: {
      sendChat, recvChat,
      sendPresence, recvPresence,
      sendTopic, recvTopic,
      sendKick, recvKick,
      sendBackfillReq, recvBackfillReq,
      sendBackfillResp, recvBackfillResp,
      sendRoomMeta, recvRoomMeta,
    },
  };
  joinedRooms.set(slug, entry);
  return entry;
}

export function leaveChatRoom(slug) {
  const entry = joinedRooms.get(slug);
  if (!entry) return;
  try { entry.room.leave(); } catch {}
  joinedRooms.delete(slug);
}

export function listJoinedRooms() {
  return [...joinedRooms.keys()];
}

export function getJoinedRoom(slug) {
  return joinedRooms.get(slug);
}

export { sign, verify, newMsgId };
