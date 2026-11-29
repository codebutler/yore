// Atlas's map, drawn in its painter worker (sdk/gui/drawing-worker.ts). The
// engine (map-canvas.ts) projects the visible datasets and posts each draw as
// a list of steps (map-frame.ts), then asks for a Paint; this replays them
// with the Painter off the page's thread. City labels are placed here, where
// text can be measured: biggest first, skipping any that would overlap.
// Land, water, roads and ink are theme colours, so a dark-mode or accent
// change repaints with no code here.

import { atIndex } from "./must.ts";
import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Dash, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import {
  boxesOverlap,
  FLAG,
  HIGHLIGHTER_WIDTH,
  isMapFrame,
  isMapOverlay,
  isMapShift,
  NOTE_WIDTH,
  type FlagTone,
  type MapFrame,
  type MapStep,
} from "./map-frame.ts";
import { BORDER, INKS, PIN_FLAG, STOP_INKS } from "./map-inks.ts";
import { POI_KINDS } from "./places/format.ts";
import { drawPoiMark } from "./places/marks.ts";
import { drawBizMark } from "./businesses/marks.ts";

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
// An annotations step's paths, built with the frame like the others.
let notePaths: (AnnotationPaths | null)[] = [];
const CELL = 128;
// The latest draw the page sent (a frame or a pan of it), and the pan.
let seq = 0;
let offset: [number, number] = [0, 0];
// A drag's preview, drawn over the frame (screen pixels).
let overlay: MapStep[] = [];
// Paints of the current frame so far (0 on its first), for the pan trace.
let framePaints = 0;

/** A colour faded by `alpha` (withOpacity replaces, so multiply first). */
const faded = (c: Color, alpha: number | undefined) =>
  alpha === undefined || alpha >= 1 ? c : c.withOpacity(c.opacity * alpha);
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
  const firstX = pts[0];
  const firstY = pts[1];
  if (firstX === undefined || firstY === undefined) return;
  path.moveTo(firstX, firstY);
  for (let i = 2; i + 1 < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    if (x !== undefined && y !== undefined) path.lineTo(x, y);
  }
  if (close) path.close();
}

/** A label: text on the label plate with its 1 px outline. */
function plateText(p: Painter, text: string, lx: number, ly: number): void {
  const tw = p.measureText(text, LABEL);
  p.drawRect(lx - 2, ly - 7, tw + 4, 14, fill(INKS.plate));
  p.drawRect(lx - 1.5, ly - 6.5, tw + 3, 13, new Paint().stroke(1).color(INKS.plateBorder));
  p.drawText(text, lx, middle(ly, LABEL), fill(INKS.ink), LABEL);
}

function cities(
  p: Painter,
  list: [number, number, boolean, string][],
  budget: number,
  [ox, oy]: [number, number],
  labels: readonly [number, number, string][] = [],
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
    const lx = x + 6;
    const ly = y - 8;
    const box: [number, number, number, number] = [lx - 2, ly - 7, tw + 4, 14];
    if (occupied.some((o) => boxesOverlap(o, box))) continue;
    occupied.push(box);
    labeled++;
    plateText(p, name, lx, ly);
  }
  // Labels with no dot of their own, after every city.
  for (const [cx, cy, name] of labels) {
    if (labeled >= budget) break;
    const x = cx + ox;
    const y = cy + oy;
    if (x < 0 || x > p.width || y < 0 || y > p.height) continue;
    const tw = p.measureText(name, LABEL);
    const lx = x + 6;
    const ly = y - 8;
    const box: [number, number, number, number] = [lx - 2, ly - 7, tw + 4, 14];
    if (occupied.some((o) => boxesOverlap(o, box))) continue;
    occupied.push(box);
    labeled++;
    plateText(p, name, lx, ly);
  }
}

/** Lettered flags on poles: (x, y) is the pole's foot, the stop's point. */
function flags(p: Painter, list: readonly [number, number, string, FlagTone][]): void {
  const pole = new Paint().stroke(1.5).color(INKS.casing);
  const edge = new Paint().stroke(1).color(INKS.casing);
  for (const [x, y, letter, tone] of list) {
    const top = y - FLAG.pole;
    const lw = p.measureText(letter, LETTER);
    const w = Math.max(FLAG.width, lw + 6);
    p.drawCircle(x, y, 2.5, fill(INKS.casing));
    p.drawLine(x, y, x, top, pole);
    p.drawRect(x, top, w, FLAG.height, fill(STOP_INKS[tone]));
    p.drawRect(x + 0.5, top + 0.5, w - 1, FLAG.height - 1, edge);
    p.drawText(
      letter,
      x + (w - lw) / 2,
      middle(top + FLAG.height / 2, LETTER),
      fill(Color.white),
      LETTER,
    );
  }
}

/** A place's callout: a ring on the point and a box beside it. */
function callout(p: Painter, x: number, y: number, title: string, detail: string): void {
  p.drawCircle(x, y, 6, new Paint().stroke(2).color(INKS.road));
  p.drawCircle(x, y, 2, fill(INKS.ink));
  if (!title && !detail) return;
  const tw = Math.max(p.measureText(title, LABEL), p.measureText(detail, LETTER));
  const w = tw + 16;
  const h = 38;
  // Beside the point, to the right and above; flipped where it would leave
  // the map.
  let bx = x + 14;
  let by = y - h - 6;
  if (bx + w > p.width - 4) bx = x - 14 - w;
  if (by < 4) by = y + 10;
  p.drawRect(bx, by, w, h, fill(INKS.plate));
  p.drawRect(bx + 0.5, by + 0.5, w - 1, h - 1, new Paint().stroke(1).color(INKS.plateBorder));
  p.drawText(title, bx + 8, middle(by + 12, LABEL), fill(INKS.ink), LABEL);
  p.drawText(detail, bx + 8, middle(by + 27, LETTER), fill(faded(INKS.ink, 0.75)), LETTER);
}

/** The scale bar and a north arrow on a plate, lower-left: the bar with end
 *  ticks and its label above, the arrow to its right. */
function scaleBar(p: Painter, px: number, label: string): void {
  const margin = 10;
  const arrow = 22;
  const w = Math.max(px, p.measureText(label, LETTER)) + 16 + arrow;
  const h = 36;
  const x = margin;
  const y = p.height - margin - h;
  p.drawRect(x, y, w, h, fill(INKS.plate));
  p.drawRect(x + 0.5, y + 0.5, w - 1, h - 1, new Paint().stroke(1).color(INKS.plateBorder));
  const ink = new Paint().stroke(1.5).color(INKS.ink);
  const bx = x + 8;
  const by = y + h - 9;
  p.drawLine(bx, by, bx + px, by, ink);
  p.drawLine(bx, by - 4, bx, by + 4, ink);
  p.drawLine(bx + px, by - 4, bx + px, by + 4, ink);
  p.drawText(label, bx, middle(y + 11, LETTER), fill(INKS.ink), LETTER);
  // North: a pointer over an "N".
  const ax = x + w - arrow / 2 - 3;
  const tip = new Path()
    .moveTo(ax, y + 5)
    .lineTo(ax + 5, y + 18)
    .lineTo(ax, y + 15)
    .lineTo(ax - 5, y + 18)
    .close();
  p.drawPath(tip, fill(INKS.ink));
  const nw = p.measureText("N", LETTER);
  p.drawText("N", ax - nw / 2, middle(y + h - 9, LETTER), fill(INKS.ink), LETTER);
}

/** An annotations step's paths: one per highlighter stroke, one for all
 *  the lines. Built with the frame and kept while pans move it. */
interface AnnotationPaths {
  highlights: Path[];
  lines: Path | null;
}
function annotationPaths(step: Extract<MapStep, { op: "annotations" }>): AnnotationPaths {
  const highlights = step.highlights.map((pts) => {
    const path = new Path();
    polyline(path, pts, false);
    return path;
  });
  let lines: Path | null = null;
  if (step.lines.length) {
    lines = new Path();
    for (const pts of step.lines) polyline(lines, pts, false);
  }
  return { highlights, lines };
}

/** The trip's annotations: highlighter strokes first (each one path, so a
 *  stroke crossing itself is inked once), then lines, then text on the
 *  label plate. Adds each text's measured width to `widths`. */
function annotations(
  p: Painter,
  step: Extract<MapStep, { op: "annotations" }>,
  widths: Record<string, number>,
  built: AnnotationPaths = annotationPaths(step),
): void {
  const hl = stroke(INKS.highlighter, HIGHLIGHTER_WIDTH);
  for (const path of built.highlights) p.drawPath(path, hl);
  if (built.lines) p.drawPath(built.lines, stroke(INKS.note, NOTE_WIDTH));
  for (const { x, y, text } of step.texts) {
    widths[text] ??= p.measureText(text, LABEL);
    plateText(p, text, x, y);
  }
}

/** A drag's preview: dashed lines and flags, built fresh (a few points). */
function drawOverlay(p: Painter, widths: Record<string, number>): void {
  for (const step of overlay) {
    if (step.op === "annotations") {
      annotations(p, step, widths);
      continue;
    }
    if (step.op === "line") {
      const path = new Path();
      for (const line of step.lines) polyline(path, line, false);
      let paint = stroke(faded(INKS[step.ink], step.alpha), step.width);
      if (step.dash) paint = paint.pathEffect(new Dash(step.dash));
      p.drawPath(path, paint);
    } else if (step.op === "flags") flags(p, step.flags);
  }
}

const canvas = workerCanvas();
canvas
  .onMessage((data) => {
    if (isMapFrame(data)) {
      frame = data;
      paths = [];
      linePaths = [];
      notePaths = [];
      seq = data.seq;
      offset = [0, 0];
      framePaints = 0;
    } else if (isMapShift(data)) {
      seq = data.seq;
      offset = data.offset;
    } else if (isMapOverlay(data)) {
      overlay = data.overlay;
    }
  })
  .onPaint(({ painter: p }) => {
    const started = performance.now();
    p.clear();
    if (!frame) return;
    // Where the recording goes, per step kind (ms), for `[atlas-perf] paint`.
    const ops: Record<string, number> = {};
    // Each annotation text's measured width, for the page's hit test.
    const textWidths: Record<string, number> = {};
    // Paths stroked or filled, their points, and paths built this paint.
    let drawn = 0;
    let points = 0;
    let built = 0;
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
            built++;
          }
          drawn++;
          for (const ring of step.rings) points += ring.length / 2;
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
            const cell = (x: number, y: number): Path => {
              const key = Math.floor(x / CELL) * 4096 + Math.floor(y / CELL);
              let path = cells.get(key);
              if (!path) cells.set(key, (path = new Path()));
              return path;
            };
            for (const line of step.lines) {
              if (line.length < 2) continue;
              polyline(cell(atIndex(line, 0), atIndex(line, 1)), line, false);
            }
            const flat = step.flat;
            if (flat)
              for (let k = 0; k + 1 < flat.starts.length; k++) {
                const a = atIndex(flat.starts, k);
                const b = atIndex(flat.starts, k + 1);
                if (b - a < 2) continue;
                const xy = flat.xy;
                const path = cell(atIndex(xy, 2 * a), atIndex(xy, 2 * a + 1));
                path.moveTo(atIndex(xy, 2 * a), atIndex(xy, 2 * a + 1));
                for (let q = a + 1; q < b; q++)
                  path.lineTo(atIndex(xy, 2 * q), atIndex(xy, 2 * q + 1));
              }
            chunks = linePaths[i] = [...cells.values()];
            built += chunks.length;
          }
          drawn += chunks.length;
          for (const line of step.lines) points += line.length / 2;
          points += (step.flat?.xy.length ?? 0) / 2;
          let paint = stroke(faded(INKS[step.ink], step.alpha), step.width);
          if (step.dash) paint = paint.pathEffect(new Dash(step.dash));
          for (const path of chunks) p.drawPath(path, paint);
          break;
        }
        case "cities":
          p.save();
          p.translate(-offset[0], -offset[1]);
          cities(p, step.cities, step.budget, offset, step.labels);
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
            p.drawPath(flag, fill(PIN_FLAG));
            if (label) plateText(p, label, x + 5, y + 5);
          }
          break;
        case "flags":
          flags(p, step.flags);
          break;
        case "dots":
          for (const [x, y] of step.dots) {
            p.drawCircle(x, y, step.radius + 1.5, fill(INKS.plate));
            p.drawCircle(x, y, step.radius, fill(INKS[step.ink]));
          }
          break;
        case "pois":
          for (const [x, y, k] of step.pois) {
            const kind = POI_KINDS[k];
            if (kind) drawPoiMark(p, kind, x, y);
          }
          break;
        case "biz":
          for (const [x, y, c] of step.marks) drawBizMark(p, c, x, y);
          break;
        case "tags":
          for (const [x, y, text] of step.tags) plateText(p, text, x, y);
          break;
        case "scale":
          // Fixed to the corner: a pan's offset does not move it.
          p.save();
          p.translate(-offset[0], -offset[1]);
          scaleBar(p, step.px, step.label);
          p.restore();
          break;
        case "callout":
          callout(p, step.x, step.y, step.title, step.detail);
          break;
        case "annotations":
          annotations(p, step, textWidths, (notePaths[i] ??= annotationPaths(step)));
          break;
      }
      ops[step.op] = (ops[step.op] ?? 0) + performance.now() - opStarted;
    });
    p.restore();
    drawOverlay(p, textWidths);
    // Recording the commands is what runs here; the flush follows the callback.
    canvas.post({
      paintMs: performance.now() - started,
      ops,
      seq,
      textWidths,
      paths: drawn,
      points,
      built,
      shift: framePaints++ > 0,
    });
  });
