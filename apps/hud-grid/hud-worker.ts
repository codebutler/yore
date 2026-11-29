// HUD Grid's picture, drawn in its painter worker on the desktop layer: a
// 2advanced-style reticle grid, corner brackets and edge ticks framing the
// working area, drifting hex glyphs, and a cursor coordinate readout that
// hides while the pointer is over a window. The page posts the working
// area and the pointer (index.ts); the desktop posts its obstacles.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import type { DesktopObstaclesMessage } from "../../sdk/system/wallpaper/worker.ts";
import { bracketPaths, edgeTicks, insideAny, makeDrift, stepDrift, type Drift } from "./layer.ts";

const CELL = 10; // the desktop's blueprint grid
const DRIFT_COUNT = 12;
// The old scene's "mono" family was the core mono stack.
const FONT = new Font("code", 12);

const line = (a: number) => new Paint().color(Color.accent).alpha(a).stroke(1);
const text = (a: number) => new Paint().color(Color.foreground).alpha(a);

// What arrives: DesktopObstaclesMessage, HudAreaMessage, HudPointerMessage.
type Rect = DesktopObstaclesMessage["rects"][number];
const isRect = (v: JsonValue): v is Rect =>
  Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number");

const isRecord = (v: JsonValue): v is { readonly [key: string]: JsonValue } =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// This worker is one run of the wallpaper: its module scope is the instance.
let width = 0;
let height = 0;
let drift: Drift[] = [];
let area: { left: number; top: number; width: number; height: number } | null = null;
let rects: readonly Rect[] = [];
let mx = -1;
let my = -1;

workerCanvas()
  .onMessage((data) => {
    if (!isRecord(data)) return;
    const num = (v: JsonValue | undefined) => (typeof v === "number" ? v : 0);
    if (data.kind === "obstacles" && Array.isArray(data.rects)) rects = data.rects.filter(isRect);
    else if (data.kind === "area")
      area = {
        left: num(data.left),
        top: num(data.top),
        width: num(data.width),
        height: num(data.height),
      };
    else if (data.kind === "pointer") {
      mx = num(data.x);
      my = num(data.y);
    }
  })
  .onUpdate(({ elapsed }) => {
    if (!width) return;
    if (!drift.length) drift = makeDrift(DRIFT_COUNT, width, height, Math.random);
    drift = stepDrift(drift, elapsed, height, Math.random);
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    const W = width;
    const H = height;
    p.clear();

    // Reticle grid: every 8 cells, brighter every 32.
    for (let x = 0; x <= W; x += CELL * 8)
      p.drawLine(x + 0.5, 0, x + 0.5, H, line(x % (CELL * 32) === 0 ? 0.18 : 0.1));
    for (let y = 0; y <= H; y += CELL * 8)
      p.drawLine(0, y + 0.5, W, y + 0.5, line(y % (CELL * 32) === 0 ? 0.18 : 0.1));

    const {
      left: ax,
      top: ay,
      width: aw,
      height: ah,
    } = area ?? {
      left: 0,
      top: 0,
      width: W,
      height: H,
    };
    for (const t of edgeTicks(aw, ah, CELL))
      p.drawLine(ax + t.x1, ay + t.y1, ax + t.x2, ay + t.y2, line(t.major ? 0.5 : 0.3));

    const bracket = line(0.35);
    for (const path of bracketPaths(aw, ah))
      for (let i = 0; i < path.length - 1; i++) {
        const from = path[i];
        const to = path[i + 1];
        if (from === undefined || to === undefined) continue;
        p.drawLine(ax + from[0], ay + from[1], ax + to[0], ay + to[1], bracket);
      }

    // Hex glyphs, centred on their point (the old align center / baseline
    // middle).
    const ascent = p.textAscent(FONT);
    const glyph = text(0.12);
    for (const g of drift)
      p.drawText(
        g.text,
        g.x - p.measureText(g.text, FONT) / 2,
        g.y + ascent - FONT.size / 2,
        glyph,
        FONT,
      );

    // The readout's top-left sits below and right of the pointer.
    if (mx >= 0 && !insideAny(rects, mx, my))
      p.drawText(
        `X:${String(Math.round(mx)).padStart(4, "0")} Y:${String(Math.round(my)).padStart(4, "0")}`,
        mx + 14,
        my + 18 + ascent,
        text(0.6),
        FONT,
      );
  });
