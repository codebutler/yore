// Stroke envelope shape + an `applyStroke()` that replays a stroke onto
// a canvas using the Paint primitives. Used both locally (when the user
// finishes a stroke we commit it via the same path peers will apply it)
// and remotely (when a stroke arrives via Trystero).
//
// Wire format:
//   { strokeId, fromPubkey, fromName, ts, tool, color, size, ...op }
//
//   op shape depends on `tool`:
//     pencil/brush/eraser → { points: [{x,y}, ...] }
//     line/rect/ellipse   → { start: {x,y}, end: {x,y} }
//     fill                → { point: {x,y} }

import { stampLine, strokeRect, strokeEllipse, floodFill } from '../paint/drawing.js';

const ERASER_COLOR = '#ffffff';

export function applyStroke(stroke, baseCtx) {
  const color = stroke.tool === 'eraser' ? ERASER_COLOR : stroke.color;
  const size = stroke.tool === 'pencil' ? 1 : (stroke.size || 1);

  switch (stroke.tool) {
    case 'pencil':
    case 'brush':
    case 'eraser': {
      const pts = stroke.points || [];
      if (pts.length === 0) return;
      // A single-point stroke (tap) still needs a stamp at the tap.
      if (pts.length === 1) {
        stampLine(baseCtx, pts[0].x, pts[0].y, pts[0].x, pts[0].y, color, size);
        return;
      }
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        stampLine(baseCtx, a.x, a.y, b.x, b.y, color, size);
      }
      return;
    }
    case 'line':
      stampLine(baseCtx, stroke.start.x, stroke.start.y, stroke.end.x, stroke.end.y, color, size);
      return;
    case 'rect':
      strokeRect(baseCtx, stroke.start.x, stroke.start.y, stroke.end.x, stroke.end.y, color, size);
      return;
    case 'ellipse':
      strokeEllipse(baseCtx, stroke.start.x, stroke.start.y, stroke.end.x, stroke.end.y, color, size);
      return;
    case 'fill':
      floodFill(baseCtx, stroke.point.x, stroke.point.y, color);
      return;
    case 'clear':
      baseCtx.fillStyle = '#ffffff';
      baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);
      return;
  }
}

// Mirror of applyStroke used for the in-progress preview while the user
// is dragging a shape tool. Doesn't touch the base canvas — just paints
// a single rubber-band preview each pointermove.
export function previewShape(previewCtx, tool, start, end, color, size) {
  previewCtx.clearRect(0, 0, previewCtx.canvas.width, previewCtx.canvas.height);
  if (tool === 'line') {
    stampLine(previewCtx, start.x, start.y, end.x, end.y, color, size);
  } else if (tool === 'rect') {
    strokeRect(previewCtx, start.x, start.y, end.x, end.y, color, size);
  } else if (tool === 'ellipse') {
    strokeEllipse(previewCtx, start.x, start.y, end.x, end.y, color, size);
  }
}

// Stroke-id generator. Same v4 UUID-ish shape used by the chat app.
export function newStrokeId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = '';
  for (const x of b) h += x.toString(16).padStart(2, '0');
  return `${h.substr(0,8)}-${h.substr(8,4)}-${h.substr(12,4)}-${h.substr(16,4)}-${h.substr(20,12)}`;
}
