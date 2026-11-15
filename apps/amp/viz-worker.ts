// Amp's visualizer, drawn in its painter worker (sdk/gui/drawing-worker.ts).
// The driver (amp-window.ts) reads the audio analysers each display frame and
// posts the reading (viz-frame.ts), then asks for a Paint; this keeps the
// MilkDrop-style trail — each past waveform zooms out, turns and fades — and
// draws it with the Painter off the page's thread.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Gradient, Paint, Path } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { isVizFrame, wavePoints, type VizFrame } from "./viz-frame.ts";

const ZOOM = 1.04;
const FADE = 0.95;
const ROTATE_DEGREES = (0.012 * 180) / Math.PI;
const TRAIL = 60;

// This worker is one visualizer's instance state: it starts with the canvas
// and ends with it, so its module scope is the instance (not app-wide state).
let frame: VizFrame = { mode: "clear" };
/** Past waveforms, newest first, as they were drawn. */
let trail: { mode: "wave" | "circle"; samples: number[] }[] = [];

const ink = Color.accent.withOpacity(0.85);
const line = new Paint().stroke(1.5).color(ink);
const barFill = new Paint().shader(Gradient.halftone(ink, 0.5));
const peakFill = new Paint().color(ink);

function wavePath(points: readonly number[], closed: boolean): Path {
  const path = new Path().moveTo(points[0] ?? 0, points[1] ?? 0);
  for (let i = 2; i + 1 < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x !== undefined && y !== undefined) path.lineTo(x, y);
  }
  return closed ? path.close() : path;
}

workerCanvas()
  .onMessage((data) => {
    if (!isVizFrame(data)) return;
    if (data.mode === "clear") trail = [];
    else if (frame.mode === "wave" || frame.mode === "circle")
      trail = [{ mode: frame.mode, samples: frame.samples }, ...trail].slice(0, TRAIL);
    frame = data;
  })
  .onPaint(({ painter: p }) => {
    p.clear();
    const W = p.width;
    const H = p.height;
    const f = frame;
    if (f.mode === "bars") {
      const n = f.levels.length;
      f.levels.forEach((v, i) => {
        const x0 = Math.round((i / n) * W);
        const x1 = Math.round(((i + 1) / n) * W);
        const w = Math.max(1, x1 - x0 - 1);
        p.drawRect(x0, H - v * H, w, v * H, barFill);
        const peak = f.peaks[i];
        if (peak !== undefined && peak >= 0)
          p.drawRect(x0, Math.round(H - peak * H), w, 2, peakFill);
      });
      return;
    }
    if (f.mode === "clear") return;
    const cx = W / 2;
    const cy = H / 2;
    // Newest first, as the trail has always drawn: an older waveform lands
    // on top, but it is fainter by then.
    for (let age = 0; age < trail.length; age++) {
      const past = trail[age];
      if (past === undefined) continue;
      const k = age + 1;
      p.save();
      p.translate(cx, cy);
      p.rotate(ROTATE_DEGREES * k);
      p.scale(ZOOM ** k);
      p.translate(-cx, -cy);
      const points = wavePoints(past.mode, past.samples, W, H);
      p.drawPath(wavePath(points, past.mode === "circle"), line.alpha(FADE ** k));
      p.restore();
    }
    p.drawPath(wavePath(wavePoints(f.mode, f.samples, W, H), f.mode === "circle"), line);
  });
