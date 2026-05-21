// Paint's sharing surface. Wraps Trystero so a Paint window can broadcast
// every completed stroke to peers in the same board, render their live
// cursors, and replay history when joining late. Lazy-loaded only when
// the user actually clicks Share — Paint stays an offline app until then.
//
// One board at a time globally: Trystero's room is a singleton here, so
// if a second Paint window tries to share we leave the first board first.
// Stroke envelopes are NOT signed (matches the "trust within a room"
// posture used for v1 of the Whiteboard) — they carry `fromPubkey` and
// `fromName` for display only.

import { log, warn } from '../buddies/debug.js';
import { ensureOnline, getTrystero, networkState } from '../../network/index.js';
import { installPresenceProtocol } from '../../network/presence.js';
import { loadOrCreate as loadIdentity, current as currentIdentity } from '../../identity.js';
import { applyStroke, newStrokeId } from './strokes.js';

const APP_ID = 'cb-board';
const ROOM_PREFIX = 'cb-board-';
const STROKE_BUFFER_CAP = 500;

// Cursor pulses: ~20 fps is smooth enough and keeps Trystero from being
// flooded by hundreds of pointermoves a second. CURSOR_STALE_MS evicts
// dots whose owner stopped sending — so an idle/disconnected peer doesn't
// leave a ghost stuck on the canvas.
const CURSOR_THROTTLE_MS = 50;
const CURSOR_STALE_MS = 4000;
const CURSOR_COLORS = ['#e91e63', '#3f51b5', '#00bcd4', '#ff9800', '#9c27b0', '#4caf50', '#795548'];

// At most one Paint window can be sharing at a time. Tracks the entry
// (Paint window state object) that currently owns the board.
let sharedEntry = null;
/**
 * @type {{
 *   slug: string,
 *   room: object,
 *   actions: { sendStroke: Function, sendPresence: Function, sendCursor: Function, sendBackfillReq: Function, sendBackfillResp: Function },
 *   members: Map<string, { pubkey: string, screenName: string, ts: number }>,
 *   strokes: Array<{ strokeId: string, [k: string]: unknown }>,
 *   presence: { stop: () => void } | null,
 * } | null}
 */
let board = null;

export function isSharing(entry) {
  return sharedEntry === entry && board !== null;
}

export function currentSlug() {
  return board?.slug || null;
}

// Start sharing `entry` to `slug`. Leaves any previous board first. The
// caller should already have prepped the entry's canvas (reset dims,
// cleared pixels) before calling — joining requests a backfill, so the
// board's history will paint over whatever's there.
export async function startSharing(entry, slug, hooks) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (sharedEntry === entry && board && board.slug === slug) return;
  if (board) await leaveBoard();

  await loadIdentity();
  await ensureOnline();
  const trystero = getTrystero();
  const room = trystero.joinRoom({ appId: APP_ID }, ROOM_PREFIX + slug);
  log('[Paint/share] joined room', slug);

  const [sendStroke,        recvStroke]        = room.makeAction('stroke');
  const [sendPresence,      recvPresence]      = room.makeAction('presence');
  const [sendCursor,        recvCursor]        = room.makeAction('cursor');
  const [sendBackfillReq,   recvBackfillReq]   = room.makeAction('bfReq');
  const [sendBackfillResp,  recvBackfillResp]  = room.makeAction('bfResp');

  board = {
    slug,
    room,
    actions: {
      sendStroke, sendPresence, sendCursor, sendBackfillReq, sendBackfillResp,
    },
    members: new Map(),  // peerId → { pubkey, screenName, ts }
    strokes: [],         // rolling stroke buffer for backfilling new joiners
    presence: null,
  };
  sharedEntry = entry;
  entry.share = {
    cursors: new Map(),  // pubkey → { x, y, name, ts }
    lastCursorSentAt: 0,
    rafId: null,
    hooks: hooks || {},
  };

  recvStroke((stroke) => {
    if (!stroke || !stroke.tool) return;
    // Trystero doesn't echo our own sends, but a second tab on the same
    // pubkey would re-deliver — dedupe by strokeId so backfills don't
    // double-paint history we already have.
    if (board.strokes.some(s => s.strokeId === stroke.strokeId)) return;
    recordStroke(stroke);
    if (entry.baseCtx) applyStroke(stroke, entry.baseCtx);
    entry.share.hooks.onRemoteStroke?.(stroke);
  });

  recvPresence((p, peerId) => {
    if (!p || !p.pubkey) return;
    board.members.set(peerId, {
      pubkey: p.pubkey,
      screenName: p.screenName,
      ts: p.ts || Date.now(),
    });
    entry.share.hooks.onMembersChange?.(memberCount());
  });

  recvCursor((c) => {
    if (!c || !c.pubkey) return;
    const me = currentIdentity();
    if (me && c.pubkey === me.signingPubkey) return;
    entry.share.cursors.set(c.pubkey, {
      x: c.x | 0, y: c.y | 0,
      name: c.screenName || '',
      ts: Date.now(),
    });
  });

  recvBackfillReq(async (_req, peerId) => {
    if (!board.strokes.length) return;
    try {
      await board.actions.sendBackfillResp(
        { strokes: board.strokes.slice(-STROKE_BUFFER_CAP) },
        peerId,
      );
    } catch (e) { warn('[Paint/share] backfill reply failed', e); }
  });

  recvBackfillResp((resp) => {
    if (!resp || !Array.isArray(resp.strokes)) return;
    const seen = new Set(board.strokes.map(s => s.strokeId));
    for (const s of resp.strokes) {
      if (seen.has(s.strokeId)) continue;
      recordStroke(s);
      if (entry.baseCtx) applyStroke(s, entry.baseCtx);
    }
    entry.share.hooks.onHistoryLoaded?.();
  });

  // Install shared presence protocol: targeted hello on each peer-join
  // + retry broadcasts + heartbeat. recv is handled by the recvPresence
  // wired above through the action returned by makeAction earlier.
  board.presence = installPresenceProtocol(room, {
    action: 'presence',
    build: () => {
      const id = currentIdentity();
      if (!id) return null;
      return {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        ts: Date.now(),
      };
    },
  });

  room.onPeerLeave((peerId) => {
    if (board.members.delete(peerId)) {
      entry.share.hooks.onMembersChange?.(memberCount());
    }
  });

  await requestBackfill();
  entry.share.hooks.onStart?.(slug);
  entry.share.hooks.onMembersChange?.(memberCount());
}

export async function stopSharing(entry) {
  if (sharedEntry !== entry) return;
  const hooks = entry.share?.hooks;
  await leaveBoard();
  entry.share = null;
  sharedEntry = null;
  hooks?.onStop?.();
}

async function leaveBoard() {
  if (!board) return;
  if (board.presence) { board.presence.stop(); board.presence = null; }
  try { board.room.leave(); } catch {}
  board = null;
}

function recordStroke(stroke) {
  if (!board) return;
  board.strokes.push(stroke);
  while (board.strokes.length > STROKE_BUFFER_CAP) board.strokes.shift();
}

function memberCount() {
  // De-dupe by pubkey (same user in two tabs = one body in the room),
  // and add 1 for ourselves — we don't put our own peerId in the map.
  const byPubkey = new Set();
  for (const m of board.members.values()) byPubkey.add(m.pubkey);
  return byPubkey.size + 1;
}

async function requestBackfill() {
  if (!board) return;
  const id = currentIdentity();
  try {
    await board.actions.sendBackfillReq({
      requesterPubkey: id?.signingPubkey,
      ts: Date.now(),
    });
  } catch (e) { warn('[Paint/share] backfill req failed', e); }
}

// Build the envelope for a local stroke just finished by the user and
// push it to peers. Records into the rolling buffer so we can backfill
// future joiners with it.
export async function broadcastStroke(entry, stroke) {
  if (!isSharing(entry)) return;
  const id = currentIdentity();
  const enriched = {
    ...stroke,
    strokeId: stroke.strokeId || newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName,
    ts: Date.now(),
  };
  recordStroke(enriched);
  try { await board.actions.sendStroke(enriched); }
  catch (e) { warn('[Paint/share] stroke send failed', e); }
}

// Throttled cursor pulse. No-op if we're either not sharing or sent one
// too recently — the throttle is dropped, not queued, since a stale
// position is worse than a missed frame.
export function broadcastCursor(entry, x, y) {
  if (!isSharing(entry)) return;
  const now = Date.now();
  if (now - entry.share.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  entry.share.lastCursorSentAt = now;
  const id = currentIdentity();
  if (!id) return;
  try {
    board.actions.sendCursor({
      pubkey: id.signingPubkey,
      screenName: id.screenName,
      x: x | 0, y: y | 0,
    });
  } catch { /* best-effort */ }
}

function cursorColorFor(pubkey) {
  let h = 0;
  for (let i = 0; i < pubkey.length; i++) h = (h * 31 + pubkey.charCodeAt(i)) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}

// rAF loop redrawing the cursor overlay. Owns ONLY the cursors layer —
// the base + preview canvases are untouched. Evicts stale entries so a
// peer who disconnected doesn't leave a frozen marker behind.
export function startCursorLoop(entry, cursorCanvas) {
  if (!entry.share || entry.share.rafId) return;
  const ctx = cursorCanvas.getContext('2d');
  const tick = () => {
    entry.share.rafId = requestAnimationFrame(tick);
    renderCursors(entry, cursorCanvas, ctx);
  };
  entry.share.rafId = requestAnimationFrame(tick);
}

export function stopCursorLoop(entry, cursorCanvas) {
  if (entry.share?.rafId) cancelAnimationFrame(entry.share.rafId);
  if (entry.share) entry.share.rafId = null;
  if (cursorCanvas) {
    const ctx = cursorCanvas.getContext('2d');
    ctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
  }
}

function renderCursors(entry, canvas, ctx) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!entry.share) return;
  const now = Date.now();
  for (const [pubkey, c] of entry.share.cursors) {
    if (now - c.ts > CURSOR_STALE_MS) {
      entry.share.cursors.delete(pubkey);
      continue;
    }
    const color = cursorColorFor(pubkey);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + 10, c.y + 4);
    ctx.lineTo(c.x + 4, c.y + 10);
    ctx.closePath();
    ctx.fill();
    if (c.name) {
      ctx.font = '11px VT323, monospace';
      ctx.textBaseline = 'top';
      const w = ctx.measureText(c.name).width + 6;
      ctx.fillStyle = color;
      ctx.fillRect(c.x + 10, c.y + 10, w, 14);
      ctx.fillStyle = 'white';
      ctx.fillText(c.name, c.x + 13, c.y + 12);
    }
  }
}

// If the shared network drops out (tray Disconnect, sleep, etc.), tear
// down the board so we don't keep firing strokes into a dead Trystero
// room. The user can re-Share to redial.
networkState.on((next, prev) => {
  if (prev === undefined) return;
  if (prev === 'online' && next !== 'online' && sharedEntry) {
    stopSharing(sharedEntry);
  }
});
