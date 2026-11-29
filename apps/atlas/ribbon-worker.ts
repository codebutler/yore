// Atlas's strip ribbon, drawn in its painter worker (sdk/gui/drawing-worker.ts).
// The panel (panels/ribbon.ts) lays the route out (ribbon.ts) and posts the
// items and the selected step's span; this only draws them:
//
//   miles │ band │ labels
//   ──────┼──────┼──────────────────────────
//     0   │  [A] │ San Francisco      stop: lettered square
//    87   │  ─o─ │ Sacramento         town: a tick on the band
//  - 199 -│-[80]-│-NEVADA- - - - -    state line: dashed, full width
//   900   │ [25]─┼─> I-25 S Denver    junction: a branch off the band
//
// Colours are theme tokens (the band is the warning amber; the Interstate
// shield is shields.ts's sign blue), so a dark-mode or accent change repaints.

import { atIndex, must } from "./must.ts";
import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Dash, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import {
  fadeStep,
  pixelRows,
  SHIELD_ART,
  silhouetteRows,
  type RibbonChange,
  type RibbonItem,
} from "./ribbon.ts";
import { INTERSTATE_BLUE, SIGN_WHITE } from "./shields.ts";
import { STOP_INKS } from "./map-inks.ts";

/** What the panel posts: the laid-out items and the selected step's span. */
export type RibbonFrame = {
  items: RibbonItem[];
  selection: [number, number] | null;
  /** Where the band runs, top and bottom; absent, from the first stop to the
   *  last (a printed page runs it from edge to edge of its stretch). */
  band?: [number, number];
  /** Drawn for paper: on white instead of the panel's colour. */
  paper?: boolean;
  /** The route's elevation (the Places disc): [y, metres or null] down the
   *  ribbon, and the lowest and highest metres. Drawn as a filled trace in
   *  a PROFILE_W column at the left; the ribbon moves right to make room. */
  profile?: { points: [number, number | null][]; low: number; high: number };
  /** Compare's or Play's Changes along the route, faded in as they land and
   *  out as they go (absent on paper). */
  changes?: RibbonChange[];
};

/** The profile column's width, px. */
export const PROFILE_W = 36;

// Columns.
const MILES_RIGHT = 34;
const BAND_X = 50;
const BAND_W = 8;
const LABEL_X = 70;

const LABEL = new Font("", 13);
const SMALL = new Font("", 11);
const SHIELD_NUM = new Font("", 11);
const middle = (y: number, font: Font) => y + font.size * 0.3;

const fill = (c: Color) => new Paint().color(c);
const BAND = Color.warning;

const INK = Color.foreground;
const DIM = Color.foreground.withOpacity(0.55);
const RULE = Color.foreground.withOpacity(0.4);
/** The dock panel's own background (DockPanelFrame paints `button`); on
 *  paper, the page itself. A printed ribbon paints in the light scheme (the
 *  print host's), so its inks are the light theme's. */
const PANEL = Color.button;
let PAPER = PANEL;

/** `text` cut with an ellipsis to fit `room` px. */
function fitText(p: Painter, text: string, font: Font, room: number): string {
  if (p.measureText(text, font) <= room) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (p.measureText(text.slice(0, mid).trimEnd() + "…", font) <= room) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + "…";
}

/** How far the ribbon is moved right (the profile column). */
let SHIFT = 0;

/** A label beside the band at `x`, cut to the ribbon's width. */
function label(p: Painter, text: string, x: number, y: number, paint: Paint, font: Font): void {
  p.drawText(fitText(p, text, font, p.width - SHIFT - x - 2), x, middle(y, font), paint, font);
}

/** The elevation trace: lowest at the column's left, highest at its right;
 *  a run of samples with no data breaks it. */
function profile(p: Painter, prof: NonNullable<RibbonFrame["profile"]>): void {
  const left = 3;
  const right = PROFILE_W - 5;
  const span = Math.max(1, prof.high - prof.low);
  const xOf = (v: number) => left + ((v - prof.low) / span) * (right - left);
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  for (const [y, v] of prof.points) {
    if (v === null) {
      if (run.length > 1) runs.push(run);
      run = [];
    } else run.push([xOf(v), y]);
  }
  if (run.length > 1) runs.push(run);
  for (const r of runs) {
    const area = new Path().moveTo(left, atIndex(r, 0)[1]);
    for (const [x, y] of r) area.lineTo(x, y);
    area.lineTo(left, must(r.at(-1), "r.at(-1)")[1]).close();
    p.drawPath(area, fill(Color.success.withOpacity(0.22)));
    const line = new Path().moveTo(atIndex(r, 0)[0], atIndex(r, 0)[1]);
    for (const [x, y] of r.slice(1)) line.lineTo(x, y);
    p.drawPath(line, new Paint().stroke(1.2).join("round").color(Color.success));
  }
  // The column's rule on its right.
  p.drawLine(PROFILE_W - 1.5, 0, PROFILE_W - 1.5, p.height, new Paint().stroke(1).color(RULE));
}

// This worker is one ribbon's instance state: it starts with the canvas and
// ends with it, so its module scope is the instance (not app-wide state).
let frame: RibbonFrame | null = null;
/** The Changes drawn, kept while they fade out after the frame drops them. */
let shownChanges: RibbonChange[] = [];
/** Their opacity, 0–1, eased toward 1 while the frame has Changes, else 0. */
let changeAlpha = 0;
/** A fade's length, seconds. */
const FADE_S = 0.35;

/** A Changes tone's ink: green where only the newer map has the road, red
 *  where only the older one does, the accent for a changed road, and the
 *  foreground for a different way. */
const TONE: Record<RibbonChange["tone"], Color> = {
  new: Color.success,
  gone: Color.danger,
  changed: Color.accent,
  different: Color.foreground,
};

/** The Changes: the band itself recoloured along the shown route's (so a
 *  shield riding the band never hides one), and a tick left of the band
 *  where the other year's route went its own way. */
function drawChanges(p: Painter, list: readonly RibbonChange[], alpha: number): void {
  if (alpha <= 0) return;
  for (const c of list) {
    const ink = TONE[c.tone].withOpacity((c.picked ? 1 : 0.8) * alpha);
    const h = Math.max(1, c.bottom - c.top);
    if (c.on === "shown") {
      const grow = c.picked ? 2 : 0;
      p.drawRect(BAND_X - grow, c.top, BAND_W + 2 * grow, h, fill(ink));
    } else p.drawRect(BAND_X - 8, c.top, c.picked ? 5 : 4, h, fill(ink));
  }
}

function isFrame(d: unknown): d is RibbonFrame {
  return !!d && typeof d === "object" && Array.isArray((d as RibbonFrame).items);
}

function rows(p: Painter, d: string, x: number, y: number, paint: Paint): void {
  for (const [rx, ry, w] of pixelRows(d)) p.drawRect(x + rx, y + ry, w, 1, paint);
}

/** A shield (24 × 24 art) centred on (cx, cy) with its number inside. */
function shield(p: Painter, item: RibbonItem, cx: number, cy: number): void {
  const kind = item.road === "US" || item.road === "S" ? item.road : "I";
  const d = SHIELD_ART[kind];
  const x = Math.round(cx - 12);
  const y = Math.round(cy - 12);
  if (kind === "I") {
    rows(p, d, x, y, fill(INTERSTATE_BLUE));
  } else {
    // An outline sign: the panel colour behind, the outline in ink.
    for (const [rx, ry, w] of silhouetteRows(d)) p.drawRect(x + rx, y + ry, w, 1, fill(PAPER));
    rows(p, d, x, y, fill(INK));
  }
  const w = p.measureText(item.label, SHIELD_NUM);
  p.drawText(
    item.label,
    cx - w / 2,
    middle(cy - (kind === "I" ? 1 : 0), SHIELD_NUM),
    fill(kind === "I" ? SIGN_WHITE : INK),
    SHIELD_NUM,
  );
}

const mileText = (item: RibbonItem) => Math.round(item.miles).toLocaleString("en-US");

function miles(p: Painter, item: RibbonItem): void {
  const text = mileText(item);
  const w = p.measureText(text, SMALL);
  p.drawText(text, MILES_RIGHT - w, middle(item.y, SMALL), fill(DIM), SMALL);
}

function draw(p: Painter, f: RibbonFrame): void {
  const { items } = f;
  const cx = BAND_X + BAND_W / 2;
  if (f.selection) {
    const [top, bottom] = f.selection;
    p.drawRect(0, top, p.width, bottom - top, fill(Color.accent.withOpacity(0.18)));
  }
  // State lines first, so the band and its marks sit over them: a dashed
  // rule across the ribbon, broken around its mileage and its state's name.
  const dashed = new Paint()
    .stroke(1)
    .color(RULE)
    .pathEffect(new Dash([4, 3]));
  for (const it of items) {
    if (it.kind !== "state") continue;
    const y = Math.round(it.y) + 0.5;
    const mw = p.measureText(mileText(it), SMALL);
    const nw = p.measureText(it.label.toUpperCase(), SMALL);
    const gaps: [number, number][] = [
      [MILES_RIGHT - mw - 3, MILES_RIGHT + 3],
      [LABEL_X - 3, LABEL_X + nw + 3],
    ];
    let x = 0;
    for (const [a, b] of gaps) {
      if (a > x) p.drawLine(x, y, a, y, dashed);
      x = b;
    }
    if (x < p.width) p.drawLine(x, y, p.width, y, dashed);
  }
  // The band, from the first stop to the last (or where the frame says).
  const stops = items.filter((i) => i.kind === "stop");
  const band: [number, number] | null =
    f.band ?? (stops.length ? [atIndex(stops, 0).y, must(stops.at(-1), "stops.at(-1)").y] : null);
  if (band) {
    const [top, bottom] = band;
    p.drawRect(BAND_X, top, BAND_W, bottom - top, fill(BAND));
    if (f.selection) {
      const t = Math.max(top, f.selection[0]);
      const b = Math.min(bottom, f.selection[1]);
      if (b > t) p.drawRect(BAND_X - 1, t, BAND_W + 2, b - t, fill(INK));
    }
  }
  // The Changes over the band, under the towns, shields and stops.
  drawChanges(p, f.paper ? [] : shownChanges, changeAlpha);
  for (const it of items) {
    switch (it.kind) {
      case "town": {
        p.drawCircle(cx, it.y, 3.5, fill(PAPER));
        p.drawCircle(cx, it.y, 3.5, new Paint().stroke(1.5).color(INK));
        label(p, it.label, LABEL_X, it.y, fill(INK), LABEL);
        miles(p, it);
        break;
      }
      case "state": {
        const text = it.label.toUpperCase();
        p.drawText(text, LABEL_X, middle(it.y, SMALL), fill(DIM), SMALL);
        miles(p, it);
        break;
      }
      case "junction": {
        // A branch off the band, past the shield that rides it, ending in an
        // arrowhead; the UI face has no "→", so the arrow is drawn and the
        // label's own arrow is left off.
        const ink = new Paint().stroke(2).cap("round").join("round").color(BAND);
        const end = LABEL_X + 6;
        p.drawLine(cx + 13, it.y, end, it.y, ink);
        p.drawPath(
          new Path()
            .moveTo(end - 4, it.y - 4)
            .lineTo(end, it.y)
            .lineTo(end - 4, it.y + 4),
          ink,
        );
        const text = it.label.replace(/^→\s*/, "");
        label(p, text, LABEL_X + 12, it.y, fill(INK), LABEL);
        miles(p, it);
        break;
      }
      case "pass":
      case "summit": {
        // A summit is a peak on the band's edge; a pass a notch.
        const x = BAND_X - 3;
        const tri =
          it.kind === "summit"
            ? new Path()
                .moveTo(x - 4, it.y + 3)
                .lineTo(x, it.y - 4)
                .lineTo(x + 4, it.y + 3)
                .close()
            : new Path()
                .moveTo(x - 4, it.y - 3)
                .lineTo(x, it.y + 4)
                .lineTo(x + 4, it.y - 3)
                .close();
        p.drawPath(tri, fill(DIM));
        label(p, it.label, LABEL_X, it.y, fill(DIM), SMALL);
        miles(p, it);
        break;
      }
      case "stop":
        break;
      case "shield":
        break;
    }
  }
  // Shields ride the band; stops sit on top of everything.
  for (const it of items) if (it.kind === "shield") shield(p, it, cx, it.y);
  for (const it of items) {
    if (it.kind !== "stop") continue;
    p.drawRect(cx - 8, it.y - 8, 16, 16, fill(STOP_INKS[it.tone ?? "mid"]));
    p.drawRect(cx - 8, it.y - 8, 16, 16, new Paint().stroke(1).color(PAPER));
    const letter = it.letter ?? "";
    const lw = p.measureText(letter, LABEL);
    p.drawText(letter, cx - lw / 2, middle(it.y, LABEL), fill(Color.white), LABEL);
    label(p, it.label, LABEL_X, it.y, fill(INK), LABEL);
    miles(p, it);
  }
}

const canvas = workerCanvas();
canvas.onMessage((data) => {
  if (!isFrame(data)) return;
  frame = data;
  // New Changes replace the old at once only if none are showing; otherwise
  // the old fade out first (onUpdate swaps them at zero).
  if (data.changes?.length && (changeAlpha === 0 || sameSpans(shownChanges, data.changes)))
    shownChanges = data.changes;
});
/** Whether two lists are the same rows (a pick moved), not a new answer. */
function sameSpans(a: readonly RibbonChange[], b: readonly RibbonChange[]): boolean {
  return (
    a.length === b.length &&
    a.every((c, i) => c.top === atIndex(b, i).top && c.tone === atIndex(b, i).tone)
  );
}
canvas.onUpdate(({ elapsed }) => {
  const next = frame?.changes ?? [];
  // A different answer: fade the old one out, then the new one in.
  const target = next.length && sameSpans(shownChanges, next) ? 1 : 0;
  changeAlpha = fadeStep(changeAlpha, target, elapsed, FADE_S);
  if (changeAlpha === 0 && next.length) shownChanges = next;
});
canvas.onPaint(({ painter }) => {
  PAPER = frame?.paper ? Color.white : PANEL;
  painter.clear(PAPER);
  if (!frame) return;
  const prof = frame.profile;
  SHIFT = prof ? PROFILE_W : 0;
  if (prof) profile(painter, prof);
  painter.save();
  painter.translate(SHIFT, 0);
  draw(painter, frame);
  painter.restore();
});
