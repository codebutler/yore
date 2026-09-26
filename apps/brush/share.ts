// Brush's sharing surface. Wraps sdk/net/yorelink/internal/yorelink-doc.ts (the generic Yjs +
// Trystero session controller shared with Page/Sheet/Slide) with a stroke-
// streaming binding: instead of diffing whole document state on a schedule,
// completed strokes are pushed one at a time into a Y.Array<StrokeEnvelope>
// as they're drawn (broadcastStroke, called directly by brush-window.ts /
// index.ts whenever a stroke finishes — Brush never uses doc-collab's
// generic pushLocal/seed). Late joiners replay the full stroke history
// because it's all sitting in the CRDT already.
//
// Stroke envelopes are NOT signed (matches the "trust within a room"
// posture used for v1 of the Whiteboard) — they carry `fromPubkey` and
// `fromName` for display only.
//
// Cursors ride Yjs awareness: broadcastCursor sets the local cursor state,
// and the rAF loop in startCursorLoop reads from awareness.getStates(). The
// active session's ydoc/yArr/awareness are stashed on `entry.share` (set
// inside createBinding, cleared on unobserve) so these functions — outside
// the binding closure — can reach them.

import { type Y, type awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import { hexColor, type Canvas, type CanvasPrimitive } from "../../sdk/gui/toolkit.ts";
import type { BrushDraft, BrushEntry } from "./brush-window.ts";
import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import { applyStroke, newStrokeId, type StrokeEnvelope } from "./strokes.ts";
import { current as currentIdentity } from "../../sdk/system/identity.ts";
import { cursorColorForPubkey } from "../../sdk/system/appearance/internal/cursor-colors.ts";

// Cursor pulses: ~20 fps is smooth enough and keeps the network from being
// flooded by hundreds of pointermoves a second.
const CURSOR_THROTTLE_MS = 50;

export interface BrushShareState {
  ydoc: Y.Doc;
  yArr: Y.Array<StrokeEnvelope>;
  awareness: awarenessProtocol.Awareness;
  lastCursorSentAt: number;
  rafId: number | null;
}

type BrushShareEntry = BrushEntry;

function shareState(entry: BrushShareEntry): BrushShareState | null {
  return entry.share ?? null;
}

const collab = createYoreLink<BrushShareEntry>({
  appId: "yore-board",
  scheme: "brush",
  createBinding({ ydoc, awareness, entry }) {
    const yArr = ydoc.getArray<StrokeEnvelope>("strokes");
    entry.share = { ydoc, yArr, awareness, lastCursorSentAt: 0, rafId: null };

    // Subscribe to remote-origin Y.Array inserts BEFORE joining so the sync
    // handshake's initial backfill triggers applyStroke for every historical
    // stroke. Walk the delta: for each `insert` op, iterate the items and
    // applyStroke.
    const onRemote = (event: Y.YArrayEvent<StrokeEnvelope>, transaction: { origin: string }) => {
      if (transaction.origin === "local") return;
      const delta = event.changes?.delta || [];
      for (const op of delta) {
        if (op.insert != null) {
          const items = (Array.isArray(op.insert) ? op.insert : [op.insert]) as StrokeEnvelope[];
          for (const stroke of items) {
            if (entry.baseSurface) {
              try {
                applyStroke(stroke, entry.baseSurface);
              } catch (error) {
                console.error("[brush] shared stroke replay failed:", error);
              }
            }
          }
        }
        // retain / delete ops aren't expected (strokes are append-only).
      }
    };

    return {
      observe() {
        yArr.observe(onRemote);
      },
      unobserve() {
        try {
          yArr.unobserve(onRemote);
        } catch {}
        entry.share = null;
      },
    };
  },
});

export const { isSharing, startHost, startPeer, stopSharing } = collab;

// Build the envelope for a local stroke just finished by the user and push
// it to peers via Y.Array. The transact origin 'local' prevents the
// binding's own observer from double-painting strokes that the local
// pointer handler already drew.
export async function broadcastStroke(entry: BrushShareEntry, stroke: BrushDraft): Promise<void> {
  const share = shareState(entry);
  if (!isSharing(entry) || !share) return;
  const id = currentIdentity();
  const enriched: StrokeEnvelope = {
    ...stroke,
    strokeId: stroke.strokeId || newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName ?? undefined,
    ts: Date.now(),
  };
  share.ydoc.transact(() => {
    share.yArr.push([enriched]);
  }, "local");
}

export function broadcastCursor(entry: BrushShareEntry, x: number, y: number): void {
  const share = shareState(entry);
  if (!isSharing(entry) || !share) return;
  const now = Date.now();
  if (now - share.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  share.lastCursorSentAt = now;
  const local = share.awareness.getLocalState() || {};
  share.awareness.setLocalState({
    ...local,
    cursor: { x: x | 0, y: y | 0 },
  });
}

export function startCursorLoop(entry: BrushShareEntry, cursors: Canvas): void {
  const share = shareState(entry);
  if (!share || share.rafId) return;
  const tick = () => {
    // Self-terminate if the session ended. stopSharing nulls entry.share
    // before onStop runs stopCursorLoop (intentional, so scheduleSave's
    // `if (entry.share) return` guard lets the post-leave save through),
    // which means stopCursorLoop can't cancel this rAF — so the loop must
    // stop itself once entry.share is gone.
    const s = shareState(entry);
    if (!s) return;
    s.rafId = requestAnimationFrame(tick);
    renderCursors(entry, cursors);
  };
  share.rafId = requestAnimationFrame(tick);
}

export function stopCursorLoop(entry: BrushShareEntry, cursors: Canvas): void {
  const share = shareState(entry);
  if (share?.rafId) cancelAnimationFrame(share.rafId);
  if (share) share.rafId = null;
  cursors.scene([]);
}

function renderCursors(entry: BrushShareEntry, cursors: Canvas): void {
  const primitives: CanvasPrimitive[] = [];
  const share = shareState(entry);
  if (!share) {
    cursors.scene([]);
    return;
  }
  const awareness = share.awareness;
  const localId = awareness.clientID;
  for (const [clientId, st] of awareness.getStates()) {
    if (clientId === localId) continue;
    const cursor = st?.cursor;
    const user = st?.user;
    if (!cursor || !user) continue;
    const color = cursorColorForPubkey(user.pubkey || String(clientId));
    primitives.push({
      type: "path",
      commands: [
        { type: "move", to: [cursor.x, cursor.y] },
        { type: "line", to: [cursor.x + 10, cursor.y + 4] },
        { type: "line", to: [cursor.x + 4, cursor.y + 10] },
        { type: "close" },
      ],
      fill: hexColor(color),
    });
    const name = user.name || "";
    if (name) {
      const w = name.length * 7 + 6;
      primitives.push(
        {
          type: "rectangle",
          origin: [cursor.x + 10, cursor.y + 10],
          size: [w, 14],
          fill: hexColor(color),
        },
        {
          type: "text",
          at: [cursor.x + 13, cursor.y + 12],
          text: name,
          color: hexColor("#ffffff"),
          size: 11,
          family: "display",
          baseline: "top",
        },
      );
    }
  }
  cursors.scene(primitives);
}
