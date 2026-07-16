// Saver-only visual. The After Dark canonical. Toasters (with bread
// slices in them) and lone slices of toast drift diagonally from the
// upper-right toward the lower-left. Wings flap on a per-item sine
// phase so they don't all flap in sync.
//
// Sprites are drawn from primitives — no asset files, just rectangles
// and triangles colored to read as silver chrome + browned bread.
// Items snap to pixel coords on render (sharp pixels, no blur) but
// motion is at sub-pixel precision so it stays smooth.

import { registerLayer } from "../../canvas-grid.js";

const SPAWN_RATE_HZ = 0.9; // expected items per second
const MAX_ITEMS = 14;
const SPEED = 60; // px/sec, diagonal
const DIR_X = -1;
const DIR_Y = 1;
const WING_HZ = 6; // flaps per second
const TOAST_RATIO = 0.3; // fraction of items that are lone toast

// Sprite dimensions (px). Render scale picks a multiplier per item so
// the sky has small/large mixed in (parallax cue).
const SPRITE_W = 44;
const SPRITE_H = 30;

interface ToastItem {
  x: number;
  y: number;
  scale: number;
  kind: "toast" | "toaster";
  wingPhase: number;
  wingHz: number;
}

interface LayerFrame {
  ctx: CanvasRenderingContext2D;
  dt: number;
  W: number;
  H: number;
}

function spawn(W: number, H: number): ToastItem {
  // Spawn off the top/right edges so items appear to fly in from sky.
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

// ── Sprites ──────────────────────────────────────────────────────────

function drawToaster(ctx: { fillStyle: string; fillRect: (arg0: any, arg1: any, arg2: number, arg3: number) => void; strokeStyle: string; lineWidth: number; beginPath: () => void; moveTo: (arg0: any, arg1: number) => void; lineTo: (arg0: number, arg1: number) => void; closePath: () => void; fill: () => void; stroke: () => void; }, x: number, y: number, scale: any, flap: number) {
  const px = (n: number) => Math.round(n);
  const s = scale;
  x = Math.round(x);
  y = Math.round(y);

  // Body: chrome silver with a darker bottom band.
  ctx.fillStyle = "#cfd6dc";
  ctx.fillRect(x, y + px(6 * s), px(32 * s), px(20 * s));
  ctx.fillStyle = "#9aa3ad";
  ctx.fillRect(x, y + px(22 * s), px(32 * s), px(4 * s));

  // Slot on top.
  ctx.fillStyle = "#181b22";
  ctx.fillRect(x + px(3 * s), y + px(5 * s), px(26 * s), px(3 * s));

  // Two bread slices peeking up out of the slot.
  ctx.fillStyle = "#d8a050";
  ctx.fillRect(x + px(5 * s), y + px(0), px(10 * s), px(7 * s));
  ctx.fillRect(x + px(17 * s), y + px(0), px(10 * s), px(7 * s));
  // Bread crust shading.
  ctx.fillStyle = "#a87530";
  ctx.fillRect(x + px(5 * s), y + px(0), px(10 * s), px(1 * s));
  ctx.fillRect(x + px(17 * s), y + px(0), px(10 * s), px(1 * s));

  // Lever / knob on the right side.
  ctx.fillStyle = "#4a4f57";
  ctx.fillRect(x + px(28 * s), y + px(14 * s), px(3 * s), px(7 * s));

  // Wings — one on each side, flapping synchronously like a bird.
  // `flap` ∈ [-1, 1] modulates the wing-tip vertical offset.
  const wingTipDy = px(5 * s * flap);
  const wingLen = px(12 * s);
  const bodyMidY = y + px(13 * s); // wing-root center
  const wingHalf = px(3 * s); // wing-root vertical half-thickness

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 1;

  // Left wing
  ctx.beginPath();
  ctx.moveTo(x, bodyMidY - wingHalf);
  ctx.lineTo(x - wingLen, bodyMidY - wingHalf - px(2 * s) + wingTipDy);
  ctx.lineTo(x - wingLen, bodyMidY + wingHalf - px(2 * s) + wingTipDy);
  ctx.lineTo(x, bodyMidY + wingHalf);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Right wing (mirrored across the body)
  const rx = x + px(32 * s);
  ctx.beginPath();
  ctx.moveTo(rx, bodyMidY - wingHalf);
  ctx.lineTo(rx + wingLen, bodyMidY - wingHalf - px(2 * s) + wingTipDy);
  ctx.lineTo(rx + wingLen, bodyMidY + wingHalf - px(2 * s) + wingTipDy);
  ctx.lineTo(rx, bodyMidY + wingHalf);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

function drawToast(ctx: { fillStyle: string; fillRect: (arg0: any, arg1: any, arg2: number, arg3: number) => void; beginPath: () => void; moveTo: (arg0: any, arg1: any) => void; lineTo: (arg0: number, arg1: any) => void; closePath: () => void; fill: () => void; strokeStyle: string; lineWidth: number; stroke: () => void; }, x: number, y: number, scale: any, flap: number) {
  const px = (n: number) => Math.round(n);
  const s = scale;
  x = Math.round(x);
  y = Math.round(y);

  // Toast slice.
  ctx.fillStyle = "#d8a050";
  ctx.fillRect(x, y + px(4 * s), px(22 * s), px(18 * s));
  // Crust shading on top + bottom.
  ctx.fillStyle = "#a87530";
  ctx.fillRect(x, y + px(4 * s), px(22 * s), px(2 * s));
  ctx.fillRect(x, y + px(20 * s), px(22 * s), px(2 * s));

  // Wings (single pair, larger).
  const wingTipDy = px(5 * s * flap);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(x, y + px(8 * s));
  ctx.lineTo(x - px(14 * s), y + px(6 * s) + wingTipDy);
  ctx.lineTo(x - px(14 * s), y + px(12 * s) + wingTipDy);
  ctx.lineTo(x, y + px(14 * s));
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y + px(8 * s));
  ctx.lineTo(x - px(14 * s), y + px(6 * s) + wingTipDy);
  ctx.moveTo(x, y + px(14 * s));
  ctx.lineTo(x - px(14 * s), y + px(12 * s) + wingTipDy);
  ctx.stroke();
}

export function create() {
  let active = false;
  let unregister: () => void = null;
  let state: { items: any[]; spawnAcc: number; } = null;

  function start() {
    if (active) return;
    active = true;
    state = { items: [], spawnAcc: 0 };
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    state = null;
  }

  function isActive() {
    return active;
  }

  function draw({ ctx, dt, W, H }) {
    if (!state) return;
    const s = state;

    // Spawn (probabilistic).
    s.spawnAcc += SPAWN_RATE_HZ * dt;
    while (s.spawnAcc >= 1 && s.items.length < MAX_ITEMS) {
      s.spawnAcc -= 1;
      s.items.push(spawn(W, H));
    }
    if (s.spawnAcc > 2) s.spawnAcc = 2; // cap so a paused tab doesn't burst

    // Update + render. Walk backwards so we can splice off-screen items.
    for (let i = s.items.length - 1; i >= 0; i--) {
      const it = s.items[i];
      it.x += DIR_X * SPEED * dt;
      it.y += DIR_Y * SPEED * dt;
      it.wingPhase += it.wingHz * dt;

      const w = SPRITE_W * it.scale;
      const h = SPRITE_H * it.scale;
      if (it.x + w * 2 < 0 || it.y - h > H + 60) {
        s.items.splice(i, 1);
        continue;
      }

      const flap = Math.sin(it.wingPhase);
      if (it.kind === "toaster") drawToaster(ctx, it.x, it.y, it.scale, flap);
      else drawToast(ctx, it.x, it.y, it.scale, flap);
    }
  }

  return { start, stop, isActive };
}
