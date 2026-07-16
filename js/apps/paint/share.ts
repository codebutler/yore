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
// Cursors ride Yjs awareness: broadcastCursor sets the local cursor state,
// and the rAF loop in startCursorLoop reads from awareness.getStates().

import { Y, awarenessProtocol } from "../../../vendor/yjs/yjs.mjs";
import { joinSession } from "../../collab/y-session.ts";
import { randomSecret, roomIdForSecret, buildJoinUrl } from "../../collab/invite.ts";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "../../identity.js";
import { applyStroke, newStrokeId } from "./strokes.ts";
import { cursorColorForPubkey } from "../../cursor-colors.ts";

const APP_ID = "cb-board";

// Cursor pulses: ~20 fps is smooth enough and keeps the network from being
// flooded by hundreds of pointermoves a second.
const CURSOR_THROTTLE_MS = 50;

// At most one Paint window can be sharing at a time. Tracks the entry
// (Paint window state object) that currently owns the board.
let sharedEntry: null = null;
/**
 * @type {{
 *   role: string,
 *   state: string,
 *   ydoc: any,
 *   yArr: any,
 *   awareness: any,
 *   session: { leave: () => Promise<void> },
 *   yArrObserver: any,
 *   memberCount: number,
 *   leaving: boolean,
 * } | null}
 */
let board: {
    role: string;
    state: string;
    ydoc: any;
    yArr: any;
    awareness: any;
    session: { leave: () => Promise<void>; };
    yArrObserver: any;
    memberCount: number;
    leaving: boolean;
} | null = null;

export function isSharing(entry: any) {
  return sharedEntry === entry && board !== null;
}

function setLocalAwarenessUser(awareness: awarenessProtocol.Awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: {
      pubkey: id?.signingPubkey || "anon",
      name: id?.screenName || "Anonymous",
    },
  });
}

// Internal: set up Y.Doc / Y.Array / awareness and join the session.
// `conn` = { roomId, password, role, expectHostPubkey? }
async function beginSession(entry: { share: { hooks: any; lastCursorSentAt?: number; rafId?: null; }; baseCtx: CanvasRenderingContext2D; win: { getAttribute: (arg0: string) => any; }; }, conn: { roomId: any; password: any; role: any; expectHostPubkey?: any; }, hooks: any) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (board) await leaveBoard();

  const ydoc = new Y.Doc();
  const yArr = ydoc.getArray("strokes");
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
  const yArrObserver = (event: { changes: { delta: any[]; }; }, transaction: { origin: string; }) => {
    if (transaction.origin === "local") return;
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

  board = {
    role: conn.role,
    state: conn.role === "host" ? "connected" : "connecting",
    ydoc,
    yArr,
    awareness,
    session: null,
    yArrObserver,
    memberCount: 1,
    leaving: false,
  };

  const session = await joinSession({
    roomId: conn.roomId,
    appId: APP_ID,
    password: conn.password,
    role: conn.role,
    expectHostPubkey: conn.expectHostPubkey,
    docName: conn.role === "host" ? entry.win?.getAttribute("label") || "" : "",
    ydoc,
    awareness,
    hooks: {
      onStatusChange: (s: { memberCount: number; state: string; }) => {
        if (!board) return;
        board.memberCount = s.memberCount;
        board.state = s.state;
        // Forward the whole status (participants, hostDocName, …); only
        // the role is ours to pin.
        entry.share?.hooks.onStatus?.({ ...s, role: conn.role });
      },
      onTeardown: () => {
        if (!board || board.leaving) return;
        if (sharedEntry === entry) {
          const h = entry.share?.hooks;
          leaveBoard().then(() => {
            // Clear entry.share and sharedEntry before firing onStop so that
            // scheduleSave (called inside the app's onStop hook) isn't blocked
            // by the "if (entry.share) return" guard in scheduleSave.
            entry.share = null;
            sharedEntry = null;
            h?.onStop?.();
          });
        }
      },
    },
  });

  board.session = session;
  entry.share.hooks.onStart?.();
}

// Host entry point: mint a fresh secret, join as host, return invite URL.
export async function startHost(entry: any, hooks: any) {
  await loadIdentity();
  const id = currentIdentity();
  if (!id?.signingPubkey)
    throw new Error("[paint/share] identity unavailable — cannot start sharing");
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  await beginSession(entry, { roomId, password: secret, role: "host" }, hooks);
  return buildJoinUrl({ scheme: "paint", secret, hostPubkey: id?.signingPubkey });
}

// Peer entry point: join an existing board via descriptor { roomId, secret, hostPubkey }.
export async function startPeer(entry: any, descriptor: { roomId: any; secret: any; hostPubkey: any; }, hooks: any) {
  await beginSession(
    entry,
    {
      roomId: descriptor.roomId,
      password: descriptor.secret,
      role: "peer",
      expectHostPubkey: descriptor.hostPubkey,
    },
    hooks,
  );
}

export async function stopSharing(entry: { share: { hooks: any; }; }) {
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
  try {
    board.yArr.unobserve(board.yArrObserver);
  } catch {}
  try {
    await board.session.leave();
  } catch {}
  try {
    board.awareness.destroy();
  } catch {}
  try {
    board.ydoc.destroy();
  } catch {}
  board = null;
}

// Build the envelope for a local stroke just finished by the user and
// push it to peers via Y.Array. The transact origin 'local' prevents the
// yArrObserver from double-painting strokes that the local pointer handler
// already drew.
export async function broadcastStroke(entry: any, stroke: { strokeId: any; }) {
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
  }, "local");
}

export function broadcastCursor(entry: { share: { lastCursorSentAt: number; }; }, x: number, y: number) {
  if (!isSharing(entry) || !board) return;
  const now = Date.now();
  if (now - entry.share.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  entry.share.lastCursorSentAt = now;
  const local = board.awareness.getLocalState() || {};
  board.awareness.setLocalState({
    ...local,
    cursor: { x: x | 0, y: y | 0 },
  });
}

export function startCursorLoop(entry: { share: { rafId: number; }; }, cursorCanvas: { getContext: (arg0: string) => any; }) {
  if (!entry.share || entry.share.rafId) return;
  const ctx = cursorCanvas.getContext("2d");
  const tick = () => {
    // Self-terminate if the session ended. stopSharing nulls entry.share
    // before onStop runs stopCursorLoop (intentional, so scheduleSave's
    // `if (entry.share) return` guard lets the post-leave save through),
    // which means stopCursorLoop can't cancel this rAF — so the loop must
    // stop itself once entry.share is gone.
    if (!entry.share) return;
    entry.share.rafId = requestAnimationFrame(tick);
    renderCursors(entry, cursorCanvas, ctx);
  };
  entry.share.rafId = requestAnimationFrame(tick);
}

export function stopCursorLoop(entry: { share: { rafId: number; }; }, cursorCanvas: { getContext: (arg0: string) => any; width: any; height: any; }) {
  if (entry.share?.rafId) cancelAnimationFrame(entry.share.rafId);
  if (entry.share) entry.share.rafId = null;
  if (cursorCanvas) {
    const ctx = cursorCanvas.getContext("2d");
    ctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
  }
}

function renderCursors(entry: any, canvas: { width: any; height: any; }, ctx: { clearRect: (arg0: number, arg1: number, arg2: any, arg3: any) => void; fillStyle: string; beginPath: () => void; moveTo: (arg0: any, arg1: any) => void; lineTo: (arg0: any, arg1: any) => void; closePath: () => void; fill: () => void; font: string; textBaseline: string; measureText: (arg0: any) => { (): any; new(): any; width: number; }; fillRect: (arg0: any, arg1: any, arg2: any, arg3: number) => void; fillText: (arg0: any, arg1: any, arg2: any) => void; }) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!board) return;
  const localId = board.awareness.clientID;
  for (const [clientId, st] of board.awareness.getStates()) {
    if (clientId === localId) continue;
    const cursor = st?.cursor;
    const user = st?.user;
    if (!cursor || !user) continue;
    const color = cursorColorForPubkey(user.pubkey || String(clientId));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cursor.x, cursor.y);
    ctx.lineTo(cursor.x + 10, cursor.y + 4);
    ctx.lineTo(cursor.x + 4, cursor.y + 10);
    ctx.closePath();
    ctx.fill();
    const name = user.name || "";
    if (name) {
      ctx.font = "11px VT323, monospace";
      ctx.textBaseline = "top";
      const w = ctx.measureText(name).width + 6;
      ctx.fillStyle = color;
      ctx.fillRect(cursor.x + 10, cursor.y + 10, w, 14);
      ctx.fillStyle = "white";
      ctx.fillText(name, cursor.x + 13, cursor.y + 12);
    }
  }
}
