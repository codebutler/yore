// Atlas's map, drawn in its painter worker (sdk/gui/drawing-worker.ts). The
// engine (map-canvas.ts) projects the visible datasets and posts each draw as
// a list of steps (map-frame.ts), then asks for a Paint; this replays them
// with the Painter off the page's thread. City labels are placed here, where
// text can be measured: biggest first, skipping any that would overlap.
// Land, water, roads and ink are theme colours, so a dark-mode or accent
// change repaints with no code here.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Dash, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import { boxesOverlap, isMapFrame, isMapShift, type MapFrame, type MapInk } from "./map-frame.ts";

// This worker is one map's instance state: it starts with the canvas and
// ends with it, so its module scope is the instance (not app-wide state).
let frame: MapFrame | null = null;
// The frame's paths, built on its first paint and kept while pans move them.
let paths: (Path | null)[] = [];
// A line step's paths, built with the frame: one path per CELL-pixel screen
// cell its pieces start in. One path per piece paid a native build and a
// draw for each of thousands of road and river pieces (overlays@2x record
// p95 128 ms); one path per step was fast while strokes stayed hairline-thin
// but, zoomed in, stroked a screen-sized outline whole (zoom@2x record p95
// +13%). Cells keep each path small on screen and their count low.
let linePaths: (Path[] | null)[] = [];
const CELL = 128;
// The latest draw the page sent (a frame or a pan of it), and the pan.
let seq = 0;
let offset: [number, number] = [0, 0];

const INKS: Record<MapInk, Color> = {
  land: Color.window,
  water: Color.accent.withOpacity(0.2),
  road: Color.accent.withOpacity(0.85),
  ink: Color.foreground,
  route: Color.rgb(43, 108, 212),
  // The selected itinerary step, overdrawn down the route's line.
  highlight: Color.white,
  // Ferry routes cross water, so the water ink itself (the sea's colour)
  // would vanish: a stronger tint of it, dashed.
  ferry: Color.accent.withOpacity(0.6),
};
/** A colour faded by `alpha` (withOpacity replaces, so multiply first). */
const faded = (c: Color, alpha: number | undefined) =>
  alpha === undefined || alpha >= 1 ? c : c.withOpacity(c.opacity * alpha);
const BORDER = Color.foreground.withOpacity(0.35);
const LABEL = new Font("", 13);
const LETTER = new Font("", 12);
// Text set on its middle, as the map always has: the UI face's baseline sits
// about 0.3 em below the middle of its em box.
const middle = (y: number, font: Font) => y + font.size * 0.3;

const fill = (c: Color) => new Paint().color(c);
const stroke = (c: Color, width: number) =>
  new Paint().stroke(width).cap("round").join("round").color(c);

function polyline(path: Path, pts: readonly number[], close: boolean): void {
  if (pts.length < 2) return;
  path.moveTo(pts[0]!, pts[1]!);
  for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i]!, pts[i + 1]!);
  if (close) path.close();
}

function cities(
  p: Painter,
  list: [number, number, boolean, string][],
  budget: number,
  [ox, oy]: [number, number],
): void {
  const ink = fill(INKS.ink);
  const occupied: [number, number, number, number][] = [];
  let labeled = 0;
  for (const [cx, cy, cap, name] of list) {
    // The list reaches past the edges for pans; only on-screen cities count.
    const x = cx + ox;
    const y = cy + oy;
    if (x < 0 || x > p.width || y < 0 || y > p.height) continue;
    p.drawCircle(x, y, cap ? 3 : 2, ink);
    if (cap) p.drawCircle(x, y, 5, new Paint().stroke(1).color(INKS.ink));
    if (labeled >= budget) continue;
    const tw = p.measureText(name, LABEL);
    const lx = x + 5;
    const ly = y - 7;
    const box: [number, number, number, number] = [lx, ly - 7, tw, 14];
    if (occupied.some((o) => boxesOverlap(o, box))) continue;
    occupied.push(box);
    labeled++;
    p.drawRect(lx - 1, ly - 7, tw + 2, 14, fill(Color.rgb(255, 255, 255).withOpacity(0.72)));
    p.drawText(name, lx, middle(ly, LABEL), ink, LABEL);
  }
}

const canvas = workerCanvas();
canvas
  .onMessage((data) => {
    if (isMapFrame(data)) {
      frame = data;
      paths = [];
      linePaths = [];
      seq = data.seq;
      offset = [0, 0];
    } else if (isMapShift(data)) {
      seq = data.seq;
      offset = data.offset;
    }
  })
  .onPaint(({ painter: p }) => {
    const started = performance.now();
    p.clear();
    if (!frame) return;
    // Where the recording goes, per step kind (ms), for `[atlas-perf] paint`.
    const ops: Record<string, number> = {};
    p.save();
    p.translate(offset[0], offset[1]);
    frame.steps.forEach((step, i) => {
      const opStarted = performance.now();
      switch (step.op) {
        case "fill":
          p.drawPaint(fill(INKS[step.ink]));
          break;
        case "rings": {
          let path = paths[i];
          if (!path) {
            path = paths[i] = new Path().fillRule("evenOdd");
            for (const ring of step.rings) polyline(path, ring, true);
          }
          if (step.fill) p.drawPath(path, fill(faded(INKS[step.fill], step.alpha)));
          // Width 0 is no outline (state lines off), not a hairline.
          if (step.width > 0)
            p.drawPath(path, new Paint().stroke(step.width).color(faded(BORDER, step.alpha)));
          break;
        }
        case "line": {
          // Pieces inside one path are inked once where they cross: a
          // translucent river network no longer piles up into a solid blot
          // where its streams meet.
          let chunks = linePaths[i];
          if (!chunks) {
            const cells = new Map<number, Path>();
            for (const line of step.lines) {
              if (line.length < 2) continue;
              const cx = Math.floor(line[0]! / CELL);
              const cy = Math.floor(line[1]! / CELL);
              const key = cx * 4096 + cy;
              let path = cells.get(key);
              if (!path) cells.set(key, (path = new Path()));
              polyline(path, line, false);
            }
            chunks = linePaths[i] = [...cells.values()];
          }
          let paint = stroke(faded(INKS[step.ink], step.alpha), step.width);
          if (step.dash) paint = paint.pathEffect(new Dash(step.dash));
          for (const path of chunks) p.drawPath(path, paint);
          break;
        }
        case "cities":
          p.save();
          p.translate(-offset[0], -offset[1]);
          cities(p, step.cities, step.budget, offset);
          p.restore();
          break;
        case "pins":
          for (const [x, y, label] of step.pins) {
            p.drawLine(x, y, x, y - 16, new Paint().stroke(1.5).color(INKS.ink));
            const flag = new Path()
              .moveTo(x, y - 16)
              .lineTo(x + 11, y - 13)
              .lineTo(x, y - 10)
              .close();
            p.drawPath(flag, fill(Color.rgb(210, 59, 59)));
            if (label) {
              const tw = p.measureText(label, LABEL);
              p.drawRect(x + 3, y - 2, tw + 2, 14, fill(Color.rgb(255, 255, 255).withOpacity(0.8)));
              p.drawText(label, x + 4, middle(y + 5, LABEL), fill(INKS.ink), LABEL);
            }
          }
          break;
        case "endpoints":
          step.points.forEach(([x, y], i) => {
            p.drawCircle(x, y, 6, fill(i === 0 ? Color.rgb(46, 158, 79) : Color.rgb(210, 59, 59)));
            p.drawCircle(x, y, 6, new Paint().stroke(2).color(Color.rgb(255, 255, 255)));
            const letter = i === 0 ? "A" : "B";
            const w = p.measureText(letter, LETTER);
            p.drawText(letter, x - w / 2, middle(y + 1, LETTER), fill(Color.white), LETTER);
          });
          break;
      }
      ops[step.op] = (ops[step.op] ?? 0) + performance.now() - opStarted;
    });
    p.restore();
    // Recording the commands is what runs here; the flush follows the callback.
    canvas.post({ paintMs: performance.now() - started, ops, seq });
  });
