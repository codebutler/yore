// Stroke envelope shape + an `applyStroke()` that replays a stroke onto
// a canvas using the Paint primitives. Used by Paint's share mode: when
// a local stroke completes we record it via the same path peers will
// apply it on receive, so what the artist sees is exactly what arrives
// for everyone else.
//
// DOM-free (#627 Phase 5 stage 6): replay draws onto the webworker-lib
// `OffscreenCanvasRenderingContext2D` the paint driver hands out (a platform
// `Canvas.context()`), and the baseline-image blit decodes through the
// platform's `decodeImage` — no DOM type is named (no-DOM gate,
// tsconfig.nodom.json).
//
// Wire format:
//   { strokeId, fromPubkey, fromName, ts, tool, color, size, ...op }
//
//   op shape depends on `tool`:
//     pencil/brush/eraser → { points: [{x,y}, ...] }
//     line/rect/ellipse   → { start: {x,y}, end: {x,y} }
//     fill                → { point: {x,y} }
//     clear               → no op fields
//     image               → { dataURL }  (full-canvas baseline blit — the
//                            host's pre-share artwork, seeded once at start)

import { decodeImage } from "../../../sdk/platform/canvas.ts";
import { stampLine, strokeRect, strokeEllipse, floodFill } from "../../pixel-draw.ts";
import type { PaintDraft } from "./paint-window.ts";

const ERASER_COLOR = "#ffffff";

// The wire envelope is a `PaintDraft` (the local in-progress-stroke shape
// paint-window.ts already builds) plus the peer/replay-only fields
// broadcastStroke (share.js) stamps on before pushing to the Y.Array.
export interface StrokeEnvelope extends PaintDraft {
  fromPubkey?: string;
  fromName?: string;
  ts?: number;
}

export function applyStroke(
  stroke: StrokeEnvelope,
  baseCtx: OffscreenCanvasRenderingContext2D,
): void {
  const color = stroke.tool === "eraser" ? ERASER_COLOR : stroke.color;
  const size = stroke.tool === "pencil" ? 1 : stroke.size || 1;

  switch (stroke.tool) {
    case "pencil":
    case "brush":
    case "eraser": {
      const pts = stroke.points || [];
      if (pts.length === 0) return;
      if (pts.length === 1) {
        stampLine(baseCtx, pts[0].x, pts[0].y, pts[0].x, pts[0].y, color, size);
        return;
      }
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1],
          b = pts[i];
        stampLine(baseCtx, a.x, a.y, b.x, b.y, color, size);
      }
      return;
    }
    case "line":
      stampLine(
        baseCtx,
        stroke.start!.x,
        stroke.start!.y,
        stroke.end!.x,
        stroke.end!.y,
        color,
        size,
      );
      return;
    case "rect":
      strokeRect(
        baseCtx,
        stroke.start!.x,
        stroke.start!.y,
        stroke.end!.x,
        stroke.end!.y,
        color,
        size,
      );
      return;
    case "ellipse":
      strokeEllipse(
        baseCtx,
        stroke.start!.x,
        stroke.start!.y,
        stroke.end!.x,
        stroke.end!.y,
        color,
        size,
      );
      return;
    case "fill":
      floodFill(baseCtx, stroke.point!.x, stroke.point!.y, color);
      return;
    case "clear":
      baseCtx.fillStyle = "#ffffff";
      baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);
      return;
    case "image": {
      // Baseline full-canvas blit (host's pre-share artwork). Image decode
      // is async; draw on load (decode failures stay silent, same as the
      // classic img.onerror path). Idempotent — replaying it again just
      // re-stamps the same pixels.
      if (!stroke.dataURL) return;
      decodeImage(stroke.dataURL)
        .then((img) => {
          try {
            baseCtx.drawImage(img, 0, 0);
          } finally {
            img.close(); // release the decoded bitmap once it is on the canvas
          }
        })
        .catch(() => {});
      return;
    }
  }
}

export function newStrokeId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = "";
  for (const x of b) h += x.toString(16).padStart(2, "0");
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
