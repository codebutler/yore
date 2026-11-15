// Disk Usage's sunburst, drawn in its painter worker (sdk/gui/drawing-worker.ts).
// The view posts a `ChartFrame` (chart-frame.ts) whenever the scan, the focus,
// the hover or the selection changes, and asks for a Paint; this draws the
// rings with the Painter off the page's thread. Each arc is a halftone of its
// colour over the gap colour (depth reads as dot density), faded while
// another arc is hovered, and outlined; the hub names the focused folder.
// Hit testing stays on the page (usage-model.ts's arcAtPoint), over the same
// sunburstGeom this draws with.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Gradient, Paint, Path } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import { sunburstGeom } from "./usage-model.ts";
import { isChartFrame, type ChartFrame } from "./chart-frame.ts";

// This worker is one chart's instance state: it starts with the canvas and
// ends with it, so its module scope is the instance (not app-wide state).
let frame: ChartFrame | null = null;

const NAME_FONT = new Font("", 14);
const SIZE_FONT = new Font("", 13);

const rgb = (c: readonly [number, number, number]) => Color.rgb(c[0], c[1], c[2]);

/** A point `r` out from the centre at angle `a` (0 = 12 o'clock, clockwise). */
function at(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** Adds a circular arc from the current point (at `a0`) to `a1` as exact
 *  conics, at most a quarter turn each. */
function arcTo(path: Path, cx: number, cy: number, r: number, a0: number, a1: number): void {
  const pieces = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const step = (a1 - a0) / pieces;
  for (let i = 0; i < pieces; i++) {
    const from = a0 + i * step;
    const half = step / 2;
    const w = Math.cos(half);
    const [qx, qy] = at(cx, cy, r / w, from + half);
    const [x, y] = at(cx, cy, r, from + step);
    path.conicTo(qx, qy, x, y, w);
  }
}

/** The ring sector between radii rIn and rOut, angles a0 to a1. */
function sector(cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number): Path {
  const path = new Path().moveTo(...at(cx, cy, rOut, a0));
  arcTo(path, cx, cy, rOut, a0, a1);
  path.lineTo(...at(cx, cy, rIn, a1));
  arcTo(path, cx, cy, rIn, a1, a0);
  return path.close();
}

workerCanvas()
  .onMessage((data) => {
    if (isChartFrame(data)) frame = data;
  })
  .onPaint(({ painter: p }) => {
    p.clear();
    const f = frame;
    if (!f?.hub) return;
    const geom = sunburstGeom(p.width, p.height, f.maxDepth);
    const gap = f.dark ? Color.rgb(28, 28, 28) : Color.rgb(255, 255, 255);
    const selectedInk = f.dark ? Color.rgb(255, 255, 255) : Color.rgb(0, 0, 0);
    for (const [ring, a0, a1, r, g, b, density, hovered, selected] of f.arcs) {
      const rIn = geom.r0 + (ring - 1) * geom.ringW;
      const rOut = rIn + geom.ringW - 1;
      const shape = sector(geom.cx, geom.cy, rIn, rOut, a0, a1);
      const fill = new Paint()
        .shader(Gradient.halftone(rgb([r, g, b]), density, gap))
        .alpha(f.hovering && !hovered ? 0.45 : 1);
      p.drawPath(shape, fill);
      p.drawPath(shape, new Paint().stroke(selected ? 1.5 : 1).color(selected ? selectedInk : gap));
    }
    // Hub: the focus total (click to go back up).
    const ink = f.dark ? Color.rgb(238, 238, 238) : Color.rgb(34, 34, 34);
    const hubFill = new Paint().color(f.dark ? Color.rgb(42, 42, 42) : Color.rgb(244, 244, 244));
    const hubRim = new Paint()
      .stroke(1)
      .color(f.dark ? Color.rgb(85, 85, 85) : Color.rgb(200, 200, 200));
    p.drawCircle(geom.cx, geom.cy, geom.r0 - 2, hubFill);
    p.drawCircle(geom.cx, geom.cy, geom.r0 - 2, hubRim);
    const text = new Paint().color(ink);
    const centred = (s: string, y: number, font: Font) => {
      p.drawText(s, geom.cx - p.measureText(s, font) / 2, y, text, font);
    };
    centred(f.hub.name, geom.cy - 3, NAME_FONT);
    centred(f.hub.size, geom.cy + 12, SIZE_FONT);
  });
