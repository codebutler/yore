// Flying Toasters' picture, drawn in its painter worker on the desktop
// layer: the After Dark canonical. Toasters (with bread in them) and lone
// slices of toast drift diagonally from the upper right toward the lower
// left, their wings flapping on each one's own sine phase so they don't all
// flap together. The sprites are drawn from rectangles and wing polygons
// in silver and browned bread. Items snap to whole pixels when drawn, but
// move at sub-pixel precision so the motion stays smooth.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";

const SPAWN_RATE_HZ = 0.9; // expected items per second
const MAX_ITEMS = 14;
const SPEED = 60; // px/sec, diagonal
const DIR_X = -1;
const DIR_Y = 1;
const WING_HZ = 6; // flaps per second
const TOAST_RATIO = 0.3; // fraction of items that are lone toast

// Sprite size (px). Each item gets its own scale, so the sky mixes small
// and large (a parallax cue).
const SPRITE_W = 44;
const SPRITE_H = 30;

const fill = (hex: string) => new Paint().color(Color.hex(hex));
const SILVER = fill("#cfd6dc");
const SILVER_DARK = fill("#9aa3ad");
const SLOT = fill("#181b22");
const BREAD = fill("#d8a050");
const CRUST = fill("#a87530");
const LEVER = fill("#4a4f57");
const WING = fill("#ffffff");
const WING_EDGE = new Paint().stroke(1).color(Color.hex("#000000")).alpha(0.25);

interface ToastItem {
  x: number;
  y: number;
  scale: number;
  kind: "toast" | "toaster";
  wingPhase: number;
  wingHz: number;
}

function spawn(W: number, H: number): ToastItem {
  // Spawn off the top/right edges so items appear to fly in from the sky.
  const fromTop = Math.random() < 0.5;
  const scale = 0.7 + Math.random() * 0.9;
  const h = SPRITE_H * scale;
  let x, y;
  if (fromTop) {
    x = Math.random() * (W + 200) - 100;
    y = -h - Math.random() * 40;
  } else {
    x = W + Math.random() * 200;
    y = Math.random() * H * 0.7;
  }
  return {
    x,
    y,
    scale,
    kind: Math.random() < TOAST_RATIO ? "toast" : "toaster",
    wingPhase: Math.random() * Math.PI * 2,
    wingHz: WING_HZ * (0.85 + Math.random() * 0.3),
  };
}

const px = (n: number) => Math.round(n);

/** A wing: a quadrilateral from its root on the body out to its tip. */
function wing(p: Painter, points: readonly (readonly [number, number])[]): void {
  const first = points[0];
  if (first === undefined) return;
  const path = new Path().moveTo(first[0], first[1]);
  for (const [x, y] of points.slice(1)) path.lineTo(x, y);
  path.close();
  p.drawPath(path, WING);
  p.drawPath(path, WING_EDGE);
}

function drawToaster(p: Painter, x: number, y: number, s: number, flap: number): void {
  x = Math.round(x);
  y = Math.round(y);
  // Body: silver with a darker bottom band.
  p.drawRect(x, y + px(6 * s), px(32 * s), px(20 * s), SILVER);
  p.drawRect(x, y + px(22 * s), px(32 * s), px(4 * s), SILVER_DARK);
  // The slot on top.
  p.drawRect(x + px(3 * s), y + px(5 * s), px(26 * s), px(3 * s), SLOT);
  // Two slices of bread peeking out of the slot, crust on top.
  p.drawRect(x + px(5 * s), y, px(10 * s), px(7 * s), BREAD);
  p.drawRect(x + px(17 * s), y, px(10 * s), px(7 * s), BREAD);
  p.drawRect(x + px(5 * s), y, px(10 * s), px(1 * s), CRUST);
  p.drawRect(x + px(17 * s), y, px(10 * s), px(1 * s), CRUST);
  // The lever on the right side.
  p.drawRect(x + px(28 * s), y + px(14 * s), px(3 * s), px(7 * s), LEVER);
  // Wings, one each side, flapping together like a bird's: `flap` in
  // [-1, 1] moves the wing tips up and down.
  const tipDy = px(5 * s * flap);
  const len = px(12 * s);
  const mid = y + px(13 * s);
  const half = px(3 * s);
  wing(p, [
    [x, mid - half],
    [x - len, mid - half - px(2 * s) + tipDy],
    [x - len, mid + half - px(2 * s) + tipDy],
    [x, mid + half],
  ]);
  const rx = x + px(32 * s);
  wing(p, [
    [rx, mid - half],
    [rx + len, mid - half - px(2 * s) + tipDy],
    [rx + len, mid + half - px(2 * s) + tipDy],
    [rx, mid + half],
  ]);
}

function drawToast(p: Painter, x: number, y: number, s: number, flap: number): void {
  x = Math.round(x);
  y = Math.round(y);
  p.drawRect(x, y + px(4 * s), px(22 * s), px(18 * s), BREAD);
  // Crust top and bottom.
  p.drawRect(x, y + px(4 * s), px(22 * s), px(2 * s), CRUST);
  p.drawRect(x, y + px(20 * s), px(22 * s), px(2 * s), CRUST);
  // One pair of wings, larger.
  const tipDy = px(5 * s * flap);
  wing(p, [
    [x, y + px(8 * s)],
    [x - px(14 * s), y + px(6 * s) + tipDy],
    [x - px(14 * s), y + px(12 * s) + tipDy],
    [x, y + px(14 * s)],
  ]);
}

// This worker is one run of the saver: its module scope is the instance.
const items: ToastItem[] = [];
let spawnAcc = 0;
let width = 0;
let height = 0;

workerCanvas()
  .onUpdate(({ elapsed: dt }) => {
    if (!width) return;
    // Spawn (probabilistically).
    spawnAcc += SPAWN_RATE_HZ * dt;
    while (spawnAcc >= 1 && items.length < MAX_ITEMS) {
      spawnAcc -= 1;
      items.push(spawn(width, height));
    }
    if (spawnAcc > 2) spawnAcc = 2; // a paused tab must not burst
    // Move, dropping what has flown off the screen.
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it === undefined) continue;
      it.x += DIR_X * SPEED * dt;
      it.y += DIR_Y * SPEED * dt;
      it.wingPhase += it.wingHz * dt;
      if (it.x + SPRITE_W * it.scale * 2 < 0 || it.y - SPRITE_H * it.scale > height + 60)
        items.splice(i, 1);
    }
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    p.clear();
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it === undefined) continue;
      const flap = Math.sin(it.wingPhase);
      if (it.kind === "toaster") drawToaster(p, it.x, it.y, it.scale, flap);
      else drawToast(p, it.x, it.y, it.scale, flap);
    }
  });
