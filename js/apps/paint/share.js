// Paint's sharing surface. Wraps y-session so a Paint window can broadcast
// every completed stroke to peers in the same board and replay history when
// joining late. Lazy-loaded only when the user actually clicks Share —
// Paint stays an offline app until then.
//
// One board at a time globally: y-session room is a singleton here, so
// if a second Paint window tries to share we leave the first board first.
// Stroke envelopes are NOT signed (matches the "trust within a room"
// posture used for v1 of the Whiteboard) — they carry `fromPubkey` and
// `fromName` for display only.
//
// Y.Array<stroke> replaces the bespoke makeAction('stroke') + backfill
// protocol. Sync is handled by y-session; no STROKE_BUFFER_CAP, no
// bfReq/bfResp actions — full history is in the CRDT.
//
// Cursor migration arrives in Task 12; broadcastCursor, startCursorLoop,
// and stopCursorLoop are no-ops in this commit.

import { Y, awarenessProtocol } from '../../../vendor/yjs/yjs.mjs';
import { joinSession } from '../../collab/y-session.js';
import { log, warn } from '../buddies/debug.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from '../../identity.js';
import { applyStroke, newStrokeId } from './strokes.js';
import { cursorColorForPubkey } from '../../cursor-colors.js';

const APP_ID = 'cb-board';

// Cursor pulses: ~20 fps is smooth enough and keeps the network from being
// flooded by hundreds of pointermoves a second.
const CURSOR_THROTTLE_MS = 50;

// At most one Paint window can be sharing at a time. Tracks the entry
// (Paint window state object) that currently owns the board.
let sharedEntry = null;
/**
 * @type {{
 *   slug: string,
 *   ydoc: any,
 *   yArr: any,
 *   awareness: any,
 *   session: { leave: () => Promise<void> },
 *   yArrObserver: any,
 *   memberCount: number,
 *   leaving: boolean,
 * } | null}
 */
let board = null;

export function isSharing(entry) {
  return sharedEntry === entry && board !== null;
}

export function currentSlug() {
  return board?.slug || null;
}

function setLocalAwarenessUser(awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: {
      pubkey: id?.signingPubkey || 'anon',
      name: id?.screenName || 'Anonymous',
    },
  });
}

// Start sharing `entry` to `slug`. Leaves any previous board first. The
// caller should already have prepped the entry's canvas (reset dims,
// cleared pixels) before calling — joining receives a full Y.Array sync,
// so the board's history will paint over whatever's there.
export async function startSharing(entry, slug, hooks) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (sharedEntry === entry && board && board.slug === slug) return;
  if (board) await leaveBoard();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yArr = ydoc.getArray('strokes');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  sharedEntry = entry;
  entry.share = {
    lastCursorSentAt: 0,
    rafId: null,
    hooks: hooks || {},
  };

  // Subscribe to remote-origin Y.Array inserts BEFORE joining so the
  // sync handshake's initial backfill triggers applyStroke for every
  // historical stroke. Walk the delta: for each `insert` op, iterate
  // the items and applyStroke.
  const yArrObserver = (event, transaction) => {
    if (transaction.origin === 'local') return;
    const delta = event.changes?.delta || [];
    for (const op of delta) {
      if (op.insert != null) {
        const items = Array.isArray(op.insert) ? op.insert : [op.insert];
        for (const stroke of items) {
          if (entry.baseCtx) applyStroke(stroke, entry.baseCtx);
        }
      }
      // retain / delete ops aren't expected (strokes are append-only).
    }
  };
  yArr.observe(yArrObserver);

  const session = await joinSession({
    slug, appId: APP_ID, ydoc, awareness,
    hooks: {
      onMembersChange: (count) => {
        if (!board) return;
        board.memberCount = count;
        entry.share?.hooks.onMembersChange?.(count);
      },
      onTeardown: () => {
        if (!board || board.leaving) return;
        if (sharedEntry === entry) {
          leaveBoard().then(() => entry.share?.hooks.onStop?.());
        }
      },
    },
  });

  board = {
    slug, ydoc, yArr, awareness, session,
    yArrObserver, memberCount: 1, leaving: false,
  };

  entry.share.hooks.onStart?.(slug);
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
  if (!board || board.leaving) return;
  board.leaving = true;
  try { board.yArr.unobserve(board.yArrObserver); } catch {}
  try { await board.session.leave(); } catch {}
  try { board.awareness.destroy(); } catch {}
  try { board.ydoc.destroy(); } catch {}
  board = null;
}

// Build the envelope for a local stroke just finished by the user and
// push it to peers via Y.Array. The transact origin 'local' prevents the
// yArrObserver from double-painting strokes that the local pointer handler
// already drew.
export async function broadcastStroke(entry, stroke) {
  if (!isSharing(entry) || !board) return;
  const id = currentIdentity();
  const enriched = {
    ...stroke,
    strokeId: stroke.strokeId || newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName,
    ts: Date.now(),
  };
  board.ydoc.transact(() => {
    board.yArr.push([enriched]);
  }, 'local');
}

// Cursor migration arrives in Task 12 — these are no-ops for one commit
// so Paint loads without errors.

export function broadcastCursor(entry, x, y) {
  // Rewired in Task 12.
}

export function startCursorLoop(entry, cursorCanvas) {
  // Rewired in Task 12.
}

export function stopCursorLoop(entry, cursorCanvas) {
  // Rewired in Task 12.
}
