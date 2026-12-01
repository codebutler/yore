// Atlas's map, drawn in its painter worker (sdk/gui/drawing-worker.ts). The
// engine (map-canvas.ts) projects the visible datasets and posts each draw as
// a list of steps (map-frame.ts), then asks for a Paint; this replays them
// with the Painter off the page's thread. City labels are placed here, where
// text can be measured: biggest first, skipping any that would overlap.
// Land, water, roads and ink are theme colours, so a dark-mode or accent
// change repaints with no code here.

import { atIndex } from "./must.ts";
import { clipPolyline, splitOnGrid } from "./clip-line.ts";
import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Dash, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import {
  boxesOverlap,
  FLAG,
  HIGHLIGHTER_WIDTH,
  isDropLayers,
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

/** A frame the page sent and the paths built from it, kept while pans move
 *  it (and while a layer is still being drawn from it). */
interface FrameState {
  readonly frame: MapFrame;
  // The frame's paths, built on first use and kept while pans move them.
  readonly paths: (Path | null)[];
  // A rings step's outline, cut to the clip box (ringOutline).
  readonly outlines: (Path[] | null)[];
  // A line step's paths: one path per CELL-pixel screen cell its pieces
  // start in. One path per piece paid a native build and a draw for each of
  // thousands of road and river pieces (overlays@2x record p95 128 ms); one
  // path per step was fast while strokes stayed hairline-thin but, zoomed
  // in, stroked a screen-sized outline whole (zoom@2x record p95 +13%).
  // Cells keep each path small on screen and their count low.
  readonly linePaths: (Path[] | null)[];
  // An annotations step's paths, built with the frame like the others.
  readonly notePaths: (AnnotationPaths | null)[];
  // Line steps whose paths are part built (lineChunks with a deadline).
  readonly building: Map<number, ChunkBuild>;
  /** The frame's build origin on the 1/64 px grid, and what that moved it
   *  by: its points are placed `shift` further, so they land on the world's
   *  grid (the same for every frame) and not on this frame's. */
  readonly origin: readonly [number, number];
  readonly shift: readonly [number, number];
}
let current: FrameState | null = null;
const CELL = 128;
/** How far past a frame's extent its lines are kept (px), rounded out to
 *  a world grid of CLIP_GRID px. */
const CLIP_PAD = 2048;
const CLIP_GRID = 1024;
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

// Points and moves on a grid of 1/64 and 1/256 pixel: binary fractions
// that 32-bit floats hold exactly. Skia's transforms are 32-bit, so a point
// moved by 412.3456 and the same point moved by 12.3456 plus 400 device
// pixels would otherwise land a hair apart, and now and then an edge pixel
// would take the next coverage level: a layer drawn at one place and copied
// to another, and the same layer drawn there afresh, then differ in a few
// scattered pixels. On the grid both sums are exact and the pictures are
// the same to the pixel (at device scales 1 and 2; other scales are not
// binary fractions). Nothing moves by more than 1/128 px.
const onGrid = (v: number) => Math.round(v * 64) / 64;
const moveOnGrid = (v: number) => Math.round(v * 256) / 256;

/** `shift` is the frame's (FrameState.shift): points go on the WORLD's grid,
 *  so two frames built at different centres put a point on the same spot. */
function polyline(
  path: Path,
  pts: readonly number[],
  close: boolean,
  shift: readonly [number, number] = [0, 0],
): void {
  if (pts.length < 2) return;
  const firstX = pts[0];
  const firstY = pts[1];
  if (firstX === undefined || firstY === undefined) return;
  const [sx, sy] = shift;
  path.moveTo(onGrid(firstX + sx), onGrid(firstY + sy));
  for (let i = 2; i + 1 < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    if (x !== undefined && y !== undefined) path.lineTo(onGrid(x + sx), onGrid(y + sy));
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
function annotationPaths(
  step: Extract<MapStep, { op: "annotations" }>,
  shift: readonly [number, number] = [0, 0],
): AnnotationPaths {
  const highlights = step.highlights.map((pts) => {
    const path = new Path();
    polyline(path, pts, false, shift);
    return path;
  });
  let lines: Path | null = null;
  if (step.lines.length) {
    lines = new Path();
    for (const pts of step.lines) polyline(lines, pts, false, shift);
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

/** What the paint of one step range needs besides the painter. */
interface StepPass {
  /** The current frame's translation (the snapped pan): screen = frame + t. */
  t: [number, number];
  readonly ops: Record<string, number>;
  readonly textWidths: Record<string, number>;
  drawn: number;
  points: number;
  built: number;
}

/** Where a frame's strokes are cut (clip-line.ts): what the frame holds and
 *  far past it, on a world grid. A stroke tens of thousands of pixels long
 *  is placed a fraction of a pixel off by the GPU; on the grid, two frames
 *  of one place mostly cut a line at the same points, and where they do
 *  not, the cuts are thousands of pixels off screen (a cut moves a
 *  stroke's ends, and a GPU stroke shifts with its ends by a hair). Null
 *  for a frame with no extent (drawn whole, uncut). */
function clipBox(fs: FrameState): [number, number, number, number] | null {
  const ext = fs.frame.layer?.extent;
  if (!ext) return null;
  const [ox, oy] = fs.origin;
  const grid = (v: number, o: number, up: boolean) =>
    (up ? Math.ceil : Math.floor)((v + o) / CLIP_GRID) * CLIP_GRID - o;
  return [
    grid(ext[0] - CLIP_PAD, ox, false),
    grid(ext[1] - CLIP_PAD, oy, false),
    grid(ext[2] + CLIP_PAD, ox, true),
    grid(ext[3] + CLIP_PAD, oy, true),
  ];
}

/** A rings step's outline as small paths: each ring cut to the clip box,
 *  then where it crosses the world's cells (clip-line.ts splitOnGrid), one
 *  path per cell (the outline's caps are butt, so the cuts do not show). A state border is one stroke
 *  thousands of pixels long; whole, it crossed the edge of every layer,
 *  and the GPU drew it a level apart along its length in two layers at
 *  different places (a swap showed a line flicker). The fill keeps the
 *  whole rings. */
function ringOutline(fs: FrameState, step: Extract<MapStep, { op: "rings" }>): Path[] {
  const box = clipBox(fs);
  const cells = new Map<number, Path>();
  const [ox, oy] = fs.origin;
  const add = (piece: readonly number[]) => {
    splitOnGrid(piece, CELL, ox, oy, (run, col, row) => {
      const key = col * 1e6 + row;
      let path = cells.get(key);
      if (!path) cells.set(key, (path = new Path()));
      polyline(path, run, false, fs.shift);
    });
  };
  for (const ring of step.rings) {
    if (ring.length < 4) continue;
    const closed = [...ring, atIndex(ring, 0), atIndex(ring, 1)];
    if (box) clipPolyline(closed, 0, closed.length / 2, box, add);
    else add(closed);
  }
  return [...cells.values()];
}

/** A line step's cells being built over several paints (lineChunks). */
interface ChunkBuild {
  readonly cells: Map<number, Path>;
  /** The next of `lines`, then of the flat pieces, to add. */
  line: number;
  piece: number;
}

/** A line step's cell paths, built on first use. With a `deadline`
 *  (performance.now()) the building stops there and carries on at the next
 *  call (null until it is done): a dense step's tens of thousands of pieces
 *  are a paint's worth of work of their own. */
function lineChunks(
  fs: FrameState,
  i: number,
  step: Extract<MapStep, { op: "line" }>,
  pass: StepPass,
  deadline = Infinity,
): Path[] | null {
  const had = fs.linePaths[i];
  if (had) return had;
  const buildStarted = performance.now();
  let build = fs.building.get(i);
  if (!build) fs.building.set(i, (build = { cells: new Map(), line: 0, piece: 0 }));
  const cells = build.cells;
  // Cells on the world's grid, not the frame's, so two frames built at
  // different centres group the same pieces into the same paths (and a
  // layer drawn from either is the same picture).
  const [ox, oy] = fs.origin;
  const cell = (x: number, y: number): Path => {
    // A row has fewer than 10⁶ cells at any zoom (2²⁴ px / CELL).
    const key = Math.floor((x + ox) / CELL) * 1e6 + Math.floor((y + oy) / CELL);
    let path = cells.get(key);
    if (!path) cells.set(key, (path = new Path()));
    return path;
  };
  const [sx, sy] = fs.shift;
  const into = (path: Path, piece: readonly number[]) => {
    path.moveTo(onGrid(atIndex(piece, 0) + sx), onGrid(atIndex(piece, 1) + sy));
    for (let q = 2; q + 1 < piece.length; q += 2)
      path.lineTo(onGrid(atIndex(piece, q) + sx), onGrid(atIndex(piece, q + 1) + sy));
  };
  // An opaque, solid stroke is cut where it crosses the cells, so no path
  // runs far past its cell (a long stroke crossing a layer's edge was drawn
  // a level apart in two layers at different places). A translucent one is
  // not: its round caps would overlap at every cut and ink a darker dot; a
  // dashed one would restart its dashes.
  const cut = !step.dash && (step.alpha ?? 1) >= 1;
  const add = (piece: readonly number[]) => {
    if (cut)
      splitOnGrid(piece, CELL, ox, oy, (run, col, row) => {
        const key = col * 1e6 + row;
        let path = cells.get(key);
        if (!path) cells.set(key, (path = new Path()));
        into(path, run);
      });
    else into(cell(atIndex(piece, 0), atIndex(piece, 1)), piece);
  };
  const box = clipBox(fs);
  const late = (n: number) => (n & 255) === 0 && performance.now() > deadline;
  const out = () => {
    pass.ops.build = (pass.ops.build ?? 0) + performance.now() - buildStarted;
    return null;
  };
  for (; build.line < step.lines.length; build.line++) {
    if (late(build.line)) return out();
    const line = atIndex(step.lines, build.line);
    if (line.length < 4) continue;
    if (box) clipPolyline(line, 0, line.length / 2, box, add);
    else add(line);
  }
  const flat = step.flat;
  if (flat)
    for (; build.piece + 1 < flat.starts.length; build.piece++) {
      if (late(build.piece)) return out();
      const a = atIndex(flat.starts, build.piece);
      const b = atIndex(flat.starts, build.piece + 1);
      if (b - a < 2) continue;
      if (box) clipPolyline(flat.xy, a, b, box, add);
      else add(flat.xy.slice(2 * a, 2 * b));
    }
  fs.building.delete(i);
  const chunks = (fs.linePaths[i] = [...cells.values()]);
  pass.built += chunks.length;
  pass.ops.build = (pass.ops.build ?? 0) + performance.now() - buildStarted;
  return chunks;
}

const linePaint = (step: Extract<MapStep, { op: "line" }>) => {
  // Pieces inside one path are inked once where they cross: a translucent
  // river network no longer piles up into a solid blot where its streams
  // meet.
  const paint = stroke(faded(INKS[step.ink], step.alpha), step.width);
  return step.dash ? paint.pathEffect(new Dash(step.dash)) : paint;
};

/** Draws a frame's steps from..to, in frame coordinates (the painter is
 *  already translated by `pass.t`). */
function drawSteps(p: Painter, fs: FrameState, from: number, to: number, pass: StepPass) {
  const steps = fs.frame.steps;
  const t = pass.t;
  for (let i = from; i < to; i++) {
    const step = atIndex(steps, i);
    const opStarted = performance.now();
    switch (step.op) {
      case "fill":
        p.drawPaint(fill(INKS[step.ink]));
        break;
      case "rings": {
        let path = fs.paths[i];
        if (!path) {
          path = fs.paths[i] = new Path().fillRule("evenOdd");
          for (const ring of step.rings) polyline(path, ring, true, fs.shift);
          pass.built++;
        }
        pass.drawn++;
        for (const ring of step.rings) pass.points += ring.length / 2;
        if (step.fill) p.drawPath(path, fill(faded(INKS[step.fill], step.alpha)));
        // Width 0 is no outline (state lines off), not a hairline.
        if (step.width > 0)
          for (const outline of (fs.outlines[i] ??= ringOutline(fs, step)))
            p.drawPath(outline, new Paint().stroke(step.width).color(faded(BORDER, step.alpha)));
        break;
      }
      case "line": {
        const chunks = lineChunks(fs, i, step, pass) ?? [];
        pass.drawn += chunks.length;
        for (const line of step.lines) pass.points += line.length / 2;
        pass.points += (step.flat?.xy.length ?? 0) / 2;
        const paint = linePaint(step);
        for (const path of chunks) p.drawPath(path, paint);
        break;
      }
      case "cities":
        p.save();
        p.translate(-t[0], -t[1]);
        cities(p, step.cities, step.budget, t, step.labels);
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
        p.translate(-t[0], -t[1]);
        scaleBar(p, step.px, step.label);
        p.restore();
        break;
      case "callout":
        callout(p, step.x, step.y, step.title, step.detail);
        break;
      case "annotations":
        annotations(
          p,
          step,
          pass.textWidths,
          (fs.notePaths[i] ??= annotationPaths(step, fs.shift)),
        );
        break;
    }
    pass.ops[step.op] = (pass.ops[step.op] ?? 0) + performance.now() - opStarted;
  }
}

// ── The map layer ─────────────────────────────────────────────────────────
// A frame's base (its first `layer.steps` steps: water, land, overlays,
// roads) is drawn into an offscreen layer (Painter.beginLayer) that reaches
// past the screen, and every paint copies it moved; only the steps after it
// (the route, marks, labels, the scale bar) are drawn each paint. A layer is
// good for a frame while its content key and scale are the frame's, and it
// is shown while it covers the screen.
//
// Placement. Every position goes through one snapped view origin V: the
// view's centre in world pixels rounded to whole device pixels. A layer is
// anchored at the V it was made at (A): its own coordinates are world
// pixels less A (plus half the screen), so frames built at different
// centres draw into it at the same place, and drawing it at A − V moves it
// by whole device pixels. A fresh layer of the same view lands on the same
// device pixels as a moved one.
//
// Drawing a layer costs a few frames' worth of stroking, so the next one is
// drawn in the background: once the view has moved part of the way to the
// shown layer's edge (or the frame's key changed), a layer centred on the
// view is begun, and each paint draws a few milliseconds of it (whole
// strokes, in order: nothing is clipped, so a layer drawn over many paints
// is the layer drawn at once), swapping it in on the paint it completes.
// The paint then asks the page for another until it is done. A shown layer
// whose key is stale stands in meanwhile (newly streamed roads appear when
// the new layer lands); only when no layer covers the screen is one drawn
// whole in a single paint.

/** How far a layer reaches past each edge of the screen: a quarter of the
 *  screen's longer side, both ways. */
const LAYER_REACH = 0.25;
/** Begin the next layer once the shown one's room past the screen falls
 *  below this fraction of the reach (soon: a layer takes many paints). */
const LAYER_RENEW = 0.9;
/** The least reach of a layer drawn whole because the background one is
 *  not ready (px): the screen and a few moves. */
const LAYER_FALLBACK_REACH = 24;
/** Recording time a paint gives the layer being drawn (ms). */
const LAYER_BUDGET_MS = 4;
const LAYER_BUDGET_MAX_MS = 10;
/** The most device pixels a layer may have on a side and in all (layers.ts
 *  refuses more; a smaller reach is used when the screen is that big). */
const LAYER_SIDE = 8192;
const LAYER_PIXELS = 32 * 1024 * 1024;

interface MapLayer {
  readonly name: string;
  readonly key: string;
  readonly scale: number;
  /** The snapped view origin it is anchored at (world px). */
  readonly anchor: readonly [number, number];
  /** What it covers, in its own coordinates: x0, y0, x1, y1. */
  readonly rect: readonly [number, number, number, number];
}
/** A layer being drawn: from which frame, and how far it has got. */
interface PendingLayer {
  readonly layer: MapLayer;
  readonly fs: FrameState;
  step: number;
  chunk: number;
  /** Recording time spent on it so far (ms), for the paint budget. */
  spent?: number;
  /** Each base step's points (progress's weights), counted once. */
  weights?: number[];
}
let shown: MapLayer[] = [];
// Asked to let every layer go (the page's redrawFresh), at the next paint;
// with keepAnchor the next layer is the one shown drawn again (the seam
// check's control: the same layer, drawn afresh at once).
let dropAll = false;
let keepAnchor = false;
let freshAnchor: MapLayer | null = null;
let pending: PendingLayer | null = null;
let layerSerial = 0;

const snapTo = (v: number, density: number) => Math.round(v * density) / density;

/** The reach each way that keeps a layer of the screen plus it within the
 *  texture limits (null when even the screen alone is too big: no layer). */
function layerReach(W: number, H: number, density: number): number | null {
  let reach = Math.max(W, H) * LAYER_REACH;
  const fits = (r: number) => {
    const w = (W + 2 * r) * density + 2;
    const h = (H + 2 * r) * density + 2;
    return w <= LAYER_SIDE && h <= LAYER_SIDE && w * h <= LAYER_PIXELS;
  };
  for (let k = 0; k < 8 && !fits(reach); k++) reach /= 2;
  return fits(reach) ? reach : fits(0) ? 0 : null;
}

type Rect = readonly [number, number, number, number];
const covers = (r: Rect, x0: number, y0: number, x1: number, y1: number) =>
  r[0] <= x0 + 1e-6 && r[1] <= y0 + 1e-6 && r[2] >= x1 - 1e-6 && r[3] >= y1 - 1e-6;

/** How far a pending layer has got, 0 to 1, by the points of its steps. */
function progress(pend: PendingLayer): number {
  const geo = pend.fs.frame.layer;
  if (!geo) return 1;
  pend.weights ??= pend.fs.frame.steps
    .slice(0, geo.steps)
    .map((step) =>
      step.op === "line"
        ? step.lines.reduce((n, l) => n + l.length, 0) + (step.flat?.xy.length ?? 0)
        : step.op === "rings"
          ? step.rings.reduce((n, r) => n + r.length, 0)
          : 2,
    );
  let total = 0;
  let done = 0;
  pend.weights.forEach((pts, i) => {
    total += pts;
    if (i < pend.step) done += pts;
    else if (i === pend.step) {
      const chunks = pend.fs.linePaths[i];
      if (chunks?.length) done += (pts * pend.chunk) / chunks.length;
    }
  });
  return total ? done / total : 1;
}

/** The recording time this paint gives the pending layer: LAYER_BUDGET_MS,
 *  or more when, at the speed the view moves, the layer shown would run
 *  out before the pending one is done (estimated from what it has cost so
 *  far), up to LAYER_BUDGET_MAX_MS. */
function layerBudget(pend: PendingLayer, room: number, speed: number): number {
  const got = progress(pend);
  const spent = pend.spent ?? 0;
  if (got <= 0.02 || spent <= 0) return LAYER_BUDGET_MS;
  const left = (spent * (1 - got)) / got;
  const paints = Math.max(1, room / Math.max(speed, 0.5) - 2);
  return Math.min(LAYER_BUDGET_MAX_MS, Math.max(LAYER_BUDGET_MS, left / paints));
}

/** Draws the pending layer's base strokes, in order, until `deadline`
 *  (performance.now()), or to the end with no deadline. True when done. */
function drawPending(p: Painter, pend: PendingLayer, pass: StepPass, deadline: number): boolean {
  const { layer, fs } = pend;
  const geo = fs.frame.layer;
  if (!geo) return true;
  const [x0, y0, x1, y1] = layer.rect;
  const continued = p.beginLayer(layer.name, x0, y0, x1 - x0, y1 - y0);
  // The canvas let the layer go (a new theme): start it again.
  if (!continued && (pend.step > 0 || pend.chunk > 0)) {
    pend.step = 0;
    pend.chunk = 0;
  }
  // Frame coordinates to the layer's: frame point x is world x + origin − W/2,
  // the layer's x is world − anchor + W/2.
  p.translate(
    moveOnGrid(fs.origin[0] - layer.anchor[0]),
    moveOnGrid(fs.origin[1] - layer.anchor[1]),
  );
  const steps = fs.frame.steps;
  while (pend.step < geo.steps) {
    if (performance.now() > deadline) break;
    const i = pend.step;
    const step = atIndex(steps, i);
    if (step.op !== "line") {
      drawSteps(p, fs, i, i + 1, pass);
      pend.step++;
      continue;
    }
    const opStarted = performance.now();
    const chunks = lineChunks(fs, i, step, pass, deadline);
    if (!chunks) break;
    const paint = linePaint(step);
    while (pend.chunk < chunks.length && performance.now() <= deadline) {
      p.drawPath(atIndex(chunks, pend.chunk), paint);
      pend.chunk++;
      pass.drawn++;
    }
    pass.ops.line = (pass.ops.line ?? 0) + performance.now() - opStarted;
    if (pend.chunk >= chunks.length) {
      pend.step++;
      pend.chunk = 0;
    }
  }
  p.endLayer();
  return pend.step >= geo.steps;
}
// The snapped view origin at the last paint: how fast the view moves.
let lastView: readonly [number, number] | null = null;

/** A new layer from `fs` anchored at (ax, ay) (the view's snapped origin,
 *  or another for the seam check's control): the screen, whose top-left
 *  is (sx, sy) in the layer's coordinates, plus `reach` each way, within
 *  what the frame holds. */
function newLayer(
  fs: FrameState,
  ax: number,
  ay: number,
  sx: number,
  sy: number,
  reach: number,
  W: number,
  H: number,
): MapLayer {
  const geo = fs.frame.layer;
  if (!geo) throw new Error("newLayer: a frame without a layer spec");
  // The frame's extent in the layer's coordinates.
  const dx = fs.origin[0] - ax;
  const dy = fs.origin[1] - ay;
  const [ex0, ey0, ex1, ey1] = geo.extent;
  return {
    name: `map${String(++layerSerial)}`,
    key: geo.key,
    scale: geo.scale,
    anchor: [ax, ay],
    rect: [
      Math.max(ex0 + dx, sx - reach),
      Math.max(ey0 + dy, sy - reach),
      Math.min(ex1 + dx, sx + W + reach),
      Math.min(ey1 + dy, sy + H + reach),
    ],
  };
}

/** Lets layers go until at most `keep` are shown (oldest first). */
function trim(p: Painter, keep: number): void {
  while (shown.length > keep) {
    // The smallest of those not in use (the last) goes first: a stopgap of
    // the screen alone is no stand-in for a layer with reach.
    const area = (l: MapLayer) => (l.rect[2] - l.rect[0]) * (l.rect[3] - l.rect[1]);
    const rest = shown.slice(0, -1);
    const gone = keep === 0 ? shown[0] : rest.reduce((a, b) => (area(b) < area(a) ? b : a));
    if (!gone) break;
    shown = shown.filter((l) => l !== gone);
    p.dropLayer(gone.name);
  }
}

const canvas = workerCanvas();
canvas
  .onMessage((data) => {
    if (isMapFrame(data)) {
      const o = data.layer?.origin ?? [0, 0];
      const origin: [number, number] = [onGrid(o[0]), onGrid(o[1])];
      current = {
        frame: data,
        paths: [],
        outlines: [],
        linePaths: [],
        notePaths: [],
        building: new Map(),
        origin,
        shift: [o[0] - origin[0], o[1] - origin[1]],
      };
      seq = data.seq;
      offset = [0, 0];
      framePaints = 0;
    } else if (isMapShift(data)) {
      seq = data.seq;
      offset = data.offset;
    } else if (isMapOverlay(data)) {
      overlay = data.overlay;
    } else if (isDropLayers(data)) {
      dropAll = true;
      keepAnchor = data.keepAnchor === true;
    }
  })
  .onPaint(({ painter: p }) => {
    const started = performance.now();
    p.clear();
    const fs = current;
    if (!fs) return;
    const geo = fs.frame.layer;
    const pass: StepPass = {
      t: offset,
      // Where the recording goes, per step kind (ms), for `[atlas-perf] paint`.
      ops: {},
      // Each annotation text's measured width, for the page's hit test.
      textWidths: {},
      drawn: 0,
      points: 0,
      built: 0,
    };
    if (dropAll) {
      dropAll = false;
      freshAnchor = keepAnchor ? (shown.at(-1) ?? null) : null;
      trim(p, 0);
      if (pending) p.dropLayer(pending.layer.name);
      pending = null;
    }
    let liveFrom = 0;
    // How the base was shown (set inside recordWhole too, so not narrowed).
    const shownAs: { use: "blit" | "record" | "none" } = { use: "none" };
    let more = false;
    // A layer drawn over several paints completed and is shown from this one.
    let swapped = false;
    // The layer shown is another key's, standing in while this key's is drawn.
    let standingIn = false;
    const W = p.width;
    const H = p.height;
    const reach = geo ? layerReach(W, H, p.density) : null;
    if (geo && reach !== null) {
      const d = p.density;
      const vx = snapTo(geo.origin[0] - offset[0], d);
      const vy = snapTo(geo.origin[1] - offset[1], d);
      pass.t = [moveOnGrid(fs.origin[0] - vx), moveOnGrid(fs.origin[1] - vy)];
      // The screen in a layer's coordinates.
      const screen = (l: MapLayer): Rect => [
        vx - l.anchor[0],
        vy - l.anchor[1],
        vx - l.anchor[0] + W,
        vy - l.anchor[1] + H,
      ];
      const showsScreen = (l: MapLayer) => l.scale === geo.scale && covers(l.rect, ...screen(l));
      const good = (l: MapLayer) => l.key === geo.key && showsScreen(l);
      // A pending layer of another scale is no use. One of an older key
      // (tiles landed since it was begun) is finished all the same and
      // stands in until this key's is drawn: dropping it at every new tile
      // left a pan over streaming overlays with no layer ever finished.
      if (pending && pending.layer.scale !== geo.scale) {
        p.dropLayer(pending.layer.name);
        pending = null;
      }
      const recordStarted = performance.now();
      // How far the view moved since the last paint (px).
      const speed = lastView ? Math.hypot(vx - lastView[0], vy - lastView[1]) : 0;
      /** Draws a layer of this frame whole, in this paint, and shows it. */
      const recordWhole = (): MapLayer => {
        const again = freshAnchor;
        freshAnchor = null;
        // A layer half drawn in the background that would cover the screen
        // and is mostly done is finished now.
        if (pending && showsScreen(pending.layer) && progress(pending) >= 0.5) {
          drawPending(p, pending, pass, Infinity);
          const made = pending.layer;
          shown.push(made);
          pending = null;
          shownAs.use = "record";
          return made;
        }
        // Otherwise the screen alone, drawn whole: what a paint cost before
        // there were layers, so running out of layer (a pan faster than the
        // next one is drawn) costs what every paint did, not a big layer's
        // worth. The background layer carries on; the full reach comes with
        // it. The seam check's control redraws the shown layer as it was.
        const made = (
          again && showsScreen(again)
            ? { ...again, name: `map${String(++layerSerial)}`, key: geo.key }
            : newLayer(
                fs,
                vx,
                vy,
                0,
                0,
                // A few moves' worth at the speed the view moves.
                pending ? Math.min(reach, Math.max(LAYER_FALLBACK_REACH, speed * 6)) : reach,
                W,
                H,
              )
        ) satisfies MapLayer;
        drawPending(p, { layer: made, fs, step: 0, chunk: 0 }, pass, Infinity);
        shown.push(made);
        shownAs.use = "record";
        return made;
      };
      // The newest good layer to show, else one that stands in.
      let front = [...shown].reverse().find(good) ?? null;
      const standIn = front ? null : ([...shown].reverse().find(showsScreen) ?? null);
      if (!front && !standIn) {
        // Nothing covers the screen: finish the pending layer if it would,
        // else draw a new one, whole, in this paint.
        front = recordWhole();
      } else {
        // Begin the next layer when the view nears the shown one's edge or
        // the shown one is stale.
        const base = front ?? standIn;
        if (!pending && base) {
          const [s0, s1, s2, s3] = screen(base);
          const room = Math.min(
            s0 - base.rect[0],
            s1 - base.rect[1],
            base.rect[2] - s2,
            base.rect[3] - s3,
          );
          if (!front || room < reach * LAYER_RENEW) {
            const next = newLayer(fs, vx, vy, 0, 0, reach, W, H);
            // Worth it only when it reaches further than the shown one.
            const nextRoom = Math.min(
              -next.rect[0],
              -next.rect[1],
              next.rect[2] - W,
              next.rect[3] - H,
            );
            if (!front || nextRoom > room + 1) pending = { layer: next, fs, step: 0, chunk: 0 };
          }
        }
        if (pending) {
          const using = front ?? standIn;
          let budget = LAYER_BUDGET_MS;
          if (using) {
            const [s0, s1, s2, s3] = screen(using);
            const room = Math.min(
              s0 - using.rect[0],
              s1 - using.rect[1],
              using.rect[2] - s2,
              using.rect[3] - s3,
            );
            budget = layerBudget(pending, room, speed);
          }
          const begun = performance.now();
          const done = drawPending(p, pending, pass, begun + budget);
          pending.spent = (pending.spent ?? 0) + performance.now() - begun;
          if (done) {
            shown.push(pending.layer);
            if (good(pending.layer)) {
              front = pending.layer;
              swapped = true;
            }
            pending = null;
          } else more = true;
        }
      }
      pass.ops["layer:record"] = performance.now() - recordStarted;
      const blitStarted = performance.now();
      const use = front ?? standIn;
      if (use && !p.drawLayer(use.name, use.anchor[0] - vx, use.anchor[1] - vy)) {
        // The canvas let its layers go (a new theme, size or density): the
        // ones listed are gone, and a half-drawn one with them. Draw this
        // frame's whole now, so no paint shows the map without its base.
        shown = [];
        pending = null;
        more = false;
        swapped = false;
        const made = recordWhole();
        p.drawLayer(made.name, made.anchor[0] - vx, made.anchor[1] - vy);
      } else if (use) {
        if (shownAs.use === "none") shownAs.use = "blit";
        standingIn = use !== front;
        // The one in use last, so a new layer replaces the other.
        shown = [...shown.filter((l) => l !== use), use];
      }
      lastView = [vx, vy];
      trim(p, 2);
      pass.ops["layer:blit"] = performance.now() - blitStarted;
      liveFrom = geo.steps;
    }
    p.save();
    p.translate(pass.t[0], pass.t[1]);
    drawSteps(p, fs, liveFrom, fs.frame.steps.length, pass);
    p.restore();
    drawOverlay(p, pass.textWidths);
    // Recording the commands is what runs here; the flush follows the callback.
    canvas.post({
      paintMs: performance.now() - started,
      ops: pass.ops,
      seq,
      textWidths: pass.textWidths,
      paths: pass.drawn,
      points: pass.points,
      built: pass.built,
      shift: framePaints++ > 0,
      layer: shownAs.use,
      swapped,
      standIn: standingIn,
      // A layer is still being drawn: the page asks for another paint.
      more,
    });
  });
