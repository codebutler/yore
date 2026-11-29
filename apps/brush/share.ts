import { promiseFrom } from "../../sdk/std/promise.ts";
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
import { nextFrame } from "../../sdk/gui/environment.ts";
import {
  hexColor,
  type VectorCanvas,
  type VectorCanvasNode,
  type VectorCanvasState,
} from "../../sdk/gui/toolkit.ts";
import type { BrushDraft, BrushEntry } from "./brush-window.ts";
import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import { applyStroke, newStrokeId, type StrokeEnvelope } from "./strokes.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import { cursorColorForPubkey } from "../../sdk/system/appearance.ts";
import { brushCursorState } from "./cursor-state.ts";

// Cursor pulses: ~20 fps is smooth enough and keeps the network from being
// flooded by hundreds of pointermoves a second.
const CURSOR_THROTTLE_MS = 50;

export interface BrushShareState {
  ydoc: Y.Doc;
  yArr: Y.Array<StrokeEnvelope>;
  awareness: awarenessProtocol.Awareness;
  lastCursorSentAt: number;
  cancelFrame: (() => void) | null;
  trace: (...values: unknown[]) => void;
}

type BrushShareEntry = BrushEntry;

function shareState(entry: BrushShareEntry): BrushShareState | null {
  return entry.share ?? null;
}

const collab = createYoreLink<BrushShareEntry>({
  appId: "yore-board",
  scheme: "brush",
  createBinding({ ydoc, awareness, entry, trace }) {
    const yArr = ydoc.getArray<StrokeEnvelope>("strokes");
    entry.share = { ydoc, yArr, awareness, lastCursorSentAt: 0, cancelFrame: null, trace };

    // Subscribe to remote-origin Y.Array inserts BEFORE joining so the sync
    // handshake's initial backfill triggers applyStroke for every historical
    // stroke. Walk the delta: for each `insert` op, iterate the items and
    // applyStroke.
    const onRemote = (event: Y.YArrayEvent<StrokeEnvelope>, transaction: { origin: string }) => {
      if (transaction.origin === "local") return;
      const delta = event.changes.delta;
      for (const op of delta) {
        if (op.insert != null) {
          const items = (Array.isArray(op.insert) ? op.insert : [op.insert]) as StrokeEnvelope[];
          for (const stroke of items) {
            trace("apply", { origin: "remote", strokeId: stroke.strokeId });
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
export function broadcastStroke(entry: BrushShareEntry, stroke: BrushDraft): Promise<void> {
  return promiseFrom(() => {
    const share = shareState(entry);
    if (!isSharing(entry) || !share) return;
    const id = currentIdentity();
    const enriched: StrokeEnvelope = {
      ...stroke,
      strokeId: stroke.strokeId || newStrokeId(),
      fromPubkey: id?.pubkey,
      fromName: id?.screenName ?? undefined,
      ts: Date.now(),
    };
    share.ydoc.transact(() => {
      share.yArr.push([enriched]);
    }, "local");
    share.trace("publish", { origin: "local", strokeId: enriched.strokeId });
  });
}

export function broadcastCursor(entry: BrushShareEntry, x: number, y: number): void {
  const share = shareState(entry);
  if (!isSharing(entry) || !share) return;
  const now = Date.now();
  if (now - share.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  share.lastCursorSentAt = now;
  const local: Record<string, unknown> = share.awareness.getLocalState() || {};
  share.awareness.setLocalState({
    ...local,
    cursor: { x: x | 0, y: y | 0 },
  });
}

// The artwork's size: the cursor layer's scene matches it.
function artSize(entry: BrushShareEntry): { width: number; height: number } {
  const art = entry.baseSurface;
  if (!art) return { width: 1, height: 1 };
  return { width: art.width, height: art.height };
}

function emptyCursorsScene(entry: BrushShareEntry): VectorCanvasState {
  return { ...artSize(entry), content: [], overlay: [] };
}

export function startCursorLoop(entry: BrushShareEntry, cursors: VectorCanvas): void {
  const share = shareState(entry);
  if (!share || share.cancelFrame) return;
  const tick = () => {
    // Self-terminate if the session ended. stopSharing nulls entry.share
    // before onStop runs stopCursorLoop (intentional, so scheduleSave's
    // `if (entry.share) return` guard lets the post-leave save through),
    // which means stopCursorLoop can't cancel this rAF — so the loop must
    // stop itself once entry.share is gone.
    const s = shareState(entry);
    if (!s) return;
    s.cancelFrame = nextFrame(cursors, tick);
    renderCursors(entry, cursors);
  };
  share.cancelFrame = nextFrame(cursors, tick);
}

export function stopCursorLoop(entry: BrushShareEntry, cursors: VectorCanvas): void {
  const share = shareState(entry);
  share?.cancelFrame?.();
  if (share) share.cancelFrame = null;
  cursors.scene(emptyCursorsScene(entry));
}

function renderCursors(entry: BrushShareEntry, cursors: VectorCanvas): void {
  const nodes: VectorCanvasNode[] = [];
  const share = shareState(entry);
  if (!share) {
    cursors.scene(emptyCursorsScene(entry));
    return;
  }
  const awareness = share.awareness;
  const localId = awareness.clientID;
  for (const [clientId, st] of awareness.getStates()) {
    if (clientId === localId) continue;
    const state: unknown = st;
    const cursor = brushCursorState(state, clientId);
    if (!cursor) continue;
    const color = cursorColorForPubkey(cursor.pubkey);
    const paint = { type: "solid" as const, color: hexColor(color) };
    nodes.push({
      kind: "path",
      rings: [
        [
          { x: cursor.x, y: cursor.y },
          { x: cursor.x + 10, y: cursor.y + 4 },
          { x: cursor.x + 4, y: cursor.y + 10 },
        ],
      ],
      paint,
    });
    const name = cursor.name;
    if (name) {
      const w = name.length * 7 + 6;
      nodes.push(
        { kind: "rectangle", x: cursor.x + 10, y: cursor.y + 10, width: w, height: 14, paint },
        {
          kind: "text",
          x: cursor.x + 13,
          y: cursor.y + 20,
          value: name,
          fontFamily: "'VT323', monospace",
          fontSize: 11,
          paint: { type: "solid", color: hexColor("#ffffff") },
        },
      );
    }
  }
  cursors.scene({ ...artSize(entry), content: [], overlay: nodes });
}
