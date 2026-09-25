// Stroke envelope shape + an `applyStroke()` that replays a stroke onto
// a canvas using the Brush primitives. Used by Brush's share mode: when
// a local stroke completes we record it via the same path peers will
// apply it on receive, so what the artist sees is exactly what arrives
// for everyone else.
//
// DOM-free (#627 Phase 5 stage 6): replay draws onto the paint pixel target
// supplied by the driver, and the baseline-image blit decodes through the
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
import type { BrushDraft } from "./brush-window.ts";
import type { CanvasPixelEditor } from "../../../sdk/platform/renderer/canvas-values-contract.ts";

const ERASER_COLOR = "#ffffff";

// The wire envelope is a `BrushDraft` (the local in-progress-stroke shape
// brush-window.ts already builds) plus the peer/replay-only fields
// broadcastStroke (share.js) stamps on before pushing to the Y.Array.
export interface StrokeEnvelope extends BrushDraft {
  fromPubkey?: string;
  fromName?: string;
  ts?: number;
}

export function applyStroke(stroke: StrokeEnvelope, editor: CanvasPixelEditor): void {
  const color = stroke.tool === "eraser" ? ERASER_COLOR : stroke.color;
  const size = stroke.tool === "pencil" ? 1 : stroke.size || 1;

  switch (stroke.tool) {
    case "pencil":
    case "brush":
    case "eraser": {
      const pts = stroke.points || [];
      if (pts.length === 0) return;
      if (pts.length === 1) {
        editor.stampLine(pts[0].x, pts[0].y, pts[0].x, pts[0].y, color, size);
        return;
      }
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1],
          b = pts[i];
        editor.stampLine(a.x, a.y, b.x, b.y, color, size);
      }
      return;
    }
    case "line":
      editor.stampLine(stroke.start!.x, stroke.start!.y, stroke.end!.x, stroke.end!.y, color, size);
      return;
    case "rect":
      editor.strokeRect(
        stroke.start!.x,
        stroke.start!.y,
        stroke.end!.x,
        stroke.end!.y,
        color,
        size,
      );
      return;
    case "ellipse":
      editor.strokeEllipse(
        stroke.start!.x,
        stroke.start!.y,
        stroke.end!.x,
        stroke.end!.y,
        color,
        size,
      );
      return;
    case "fill":
      editor.floodFill(stroke.point!.x, stroke.point!.y, color);
      return;
    case "clear":
      editor.fill("#ffffff");
      return;
    case "image": {
      // Baseline full-canvas blit (host's pre-share artwork). Image decode
      // is async; draw on load (decode failures stay silent, same as the
      // classic img.onerror path). Idempotent — replaying it again just
      // re-stamps the same pixels.
      if (!stroke.dataURL) return;
      decodeImage(stroke.dataURL)
        .then((img) => editor.blitImage(img, 0, 0))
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
