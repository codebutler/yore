// Glider's 1-bit playfield, drawn in its painter worker
// (sdk/gui/drawing-worker.ts). The driver (glider-window.ts) steps the game
// and posts each frame's picture (game.ts's renderGame: sprites by name,
// dots, the cross-fade), then asks for a Paint; this draws the room's walls
// and that picture with the Painter off the page's thread, at the canvas's
// 512×342 backing pixels. Ink and paper swap in dark mode with no code here.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Gradient, Paint, Path } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { CEIL_Y, FLOOR_Y, WALL_W, type GliderPicture } from "./game.ts";
import { SPRITES } from "./sprites.ts";

// This worker is one playfield's instance state: it starts with the canvas
// and ends with it, so its module scope is the instance (not app-wide state).
let picture: GliderPicture | null = null;

const INK = Color.adaptive("#000000", "#ffffff");
const PAPER = Color.adaptive("#ffffff", "#000000");
const ink = new Paint().color(INK);
const paper = new Paint().color(PAPER);
// The room's back wall: a sparse halftone of ink, one dot in sixteen.
const backWall = new Paint().shader(Gradient.halftone(INK, 0.0625, PAPER));
const shelf = new Paint().stroke(1).color(INK);

// Each sprite as one path of its lit pixels, built the first time it shows.
const paths = new Map<string, Path>();
function spritePath(name: string): Path | null {
  const had = paths.get(name);
  if (had) return had;
  const grid = SPRITES[name];
  if (!grid) return null;
  const path = new Path();
  grid.forEach((row, y) => row.forEach((on, x) => on && path.addRect(x, y, 1, 1)));
  paths.set(name, path);
  return path;
}

function isPicture(data: JsonValue): data is GliderPicture {
  return (
    typeof data === "object" &&
    data !== null &&
    "sprites" in data &&
    Array.isArray((data as { readonly [key: string]: JsonValue })["sprites"])
  );
}

workerCanvas()
  .onMessage((data) => {
    if (isPicture(data)) picture = data;
  })
  .onPaint(({ painter: p }) => {
    const f = picture;
    if (!f) return;
    const W = f.width;
    const H = f.height;
    p.drawRect(0, 0, W, H, paper);
    p.drawRect(WALL_W, CEIL_Y, W - WALL_W * 2, FLOOR_Y - CEIL_Y, backWall);
    p.drawRect(0, 0, W, CEIL_Y, ink);
    p.drawRect(0, FLOOR_Y, W, H - FLOOR_Y, ink);
    p.drawRect(0, 0, WALL_W, H, ink);
    p.drawRect(W - WALL_W, 0, WALL_W, H, ink);
    p.drawLine(WALL_W, CEIL_Y + 18, W - WALL_W, CEIL_Y + 18, shelf);
    for (const [name, x, y, flip] of f.sprites) {
      const path = spritePath(name);
      if (!path) continue;
      p.save();
      p.translate(flip ? x + SPRITES[name]![0]!.length : x, y);
      if (flip) p.scale(-1, 1);
      p.drawPath(path, ink);
      p.restore();
    }
    for (const [x, y, w, h] of f.dots) p.drawRect(x, y, w, h, ink);
    if (f.fade > 0) p.drawRect(0, 0, W, H, new Paint().color(PAPER).alpha(f.fade));
  });
