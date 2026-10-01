// Saver-only visual. The After Dark canonical. Toasters (with bread
// slices in them) and lone slices of toast drift diagonally from the
// upper-right toward the lower-left. Wings flap on a per-item sine
// phase so they don't all flap in sync.
//
// Sprites are drawn from primitives — no asset files, just rectangles
// and triangles colored to read as silver window + browned bread.
// Items snap to pixel coords on render (sharp pixels, no blur) but
// motion is at sub-pixel precision so it stays smooth.
//
import { registerLayer, type GridDrawState } from "../../sdk/system/wallpaper.ts";
import { hexColor, rgbColor } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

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
const wingStroke = colorPaint(rgbColor(0, 0, 0, 0.25));

interface ToastItem {
  x: number;
  y: number;
  scale: number;
  kind: "toast" | "toaster";
  wingPhase: number;
  wingHz: number;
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

function drawToaster(add: GridDrawState["add"], x: number, y: number, scale: number, flap: number) {
  const px = (n: number) => Math.round(n);
  const s = scale;
  x = Math.round(x);
  y = Math.round(y);

  // Body: window silver with a darker bottom band.
  add(
    {
      type: "rectangle",
      origin: [x, y + px(6 * s)],
      size: [px(32 * s), px(20 * s)],
      fill: colorPaint(hexColor("#cfd6dc")),
    },
    {
      type: "rectangle",
      origin: [x, y + px(22 * s)],
      size: [px(32 * s), px(4 * s)],
      fill: colorPaint(hexColor("#9aa3ad")),
    },
  );

  // Slot on top.
  add({
    type: "rectangle",
    origin: [x + px(3 * s), y + px(5 * s)],
    size: [px(26 * s), px(3 * s)],
    fill: colorPaint(hexColor("#181b22")),
  });

  // Two bread slices peeking up out of the slot.
  add(
    {
      type: "rectangle",
      origin: [x + px(5 * s), y],
      size: [px(10 * s), px(7 * s)],
      fill: colorPaint(hexColor("#d8a050")),
    },
    {
      type: "rectangle",
      origin: [x + px(17 * s), y],
      size: [px(10 * s), px(7 * s)],
      fill: colorPaint(hexColor("#d8a050")),
    },
  );
  // Bread crust shading.
  add(
    {
      type: "rectangle",
      origin: [x + px(5 * s), y],
      size: [px(10 * s), px(1 * s)],
      fill: colorPaint(hexColor("#a87530")),
    },
    {
      type: "rectangle",
      origin: [x + px(17 * s), y],
      size: [px(10 * s), px(1 * s)],
      fill: colorPaint(hexColor("#a87530")),
    },
  );

  // Lever / knob on the right side.
  add({
    type: "rectangle",
    origin: [x + px(28 * s), y + px(14 * s)],
    size: [px(3 * s), px(7 * s)],
    fill: colorPaint(hexColor("#4a4f57")),
  });

  // Wings — one on each side, flapping synchronously like a bird.
  // `flap` ∈ [-1, 1] modulates the wing-tip vertical offset.
  const wingTipDy = px(5 * s * flap);
  const wingLen = px(12 * s);
  const bodyMidY = y + px(13 * s); // wing-root center
  const wingHalf = px(3 * s); // wing-root vertical half-thickness

  // Left wing
  add({
    type: "path",
    commands: [
      { type: "move", to: [x, bodyMidY - wingHalf] },
      { type: "line", to: [x - wingLen, bodyMidY - wingHalf - px(2 * s) + wingTipDy] },
      { type: "line", to: [x - wingLen, bodyMidY + wingHalf - px(2 * s) + wingTipDy] },
      { type: "line", to: [x, bodyMidY + wingHalf] },
      { type: "close" },
    ],
    fill: colorPaint(hexColor("#ffffff")),
    stroke: wingStroke,
    strokeWidth: 1,
  });

  // Right wing (mirrored across the body)
  const rx = x + px(32 * s);
  add({
    type: "path",
    commands: [
      { type: "move", to: [rx, bodyMidY - wingHalf] },
      { type: "line", to: [rx + wingLen, bodyMidY - wingHalf - px(2 * s) + wingTipDy] },
      { type: "line", to: [rx + wingLen, bodyMidY + wingHalf - px(2 * s) + wingTipDy] },
      { type: "line", to: [rx, bodyMidY + wingHalf] },
      { type: "close" },
    ],
    fill: colorPaint(hexColor("#ffffff")),
    stroke: wingStroke,
    strokeWidth: 1,
  });
}

function drawToast(add: GridDrawState["add"], x: number, y: number, scale: number, flap: number) {
  const px = (n: number) => Math.round(n);
  const s = scale;
  x = Math.round(x);
  y = Math.round(y);

  // Toast slice.
  add({
    type: "rectangle",
    origin: [x, y + px(4 * s)],
    size: [px(22 * s), px(18 * s)],
    fill: colorPaint(hexColor("#d8a050")),
  });
  // Crust shading on top + bottom.
  add(
    {
      type: "rectangle",
      origin: [x, y + px(4 * s)],
      size: [px(22 * s), px(2 * s)],
      fill: colorPaint(hexColor("#a87530")),
    },
    {
      type: "rectangle",
      origin: [x, y + px(20 * s)],
      size: [px(22 * s), px(2 * s)],
      fill: colorPaint(hexColor("#a87530")),
    },
  );

  // Wings (single pair, larger).
  const wingTipDy = px(5 * s * flap);
  add({
    type: "path",
    commands: [
      { type: "move", to: [x, y + px(8 * s)] },
      { type: "line", to: [x - px(14 * s), y + px(6 * s) + wingTipDy] },
      { type: "line", to: [x - px(14 * s), y + px(12 * s) + wingTipDy] },
      { type: "line", to: [x, y + px(14 * s)] },
      { type: "close" },
    ],
    fill: colorPaint(hexColor("#ffffff")),
    stroke: wingStroke,
    strokeWidth: 1,
  });
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let state: { items: ToastItem[]; spawnAcc: number } | null = null;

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

  function draw({ add, dt, W, H }: GridDrawState) {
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
      if (it.kind === "toaster") drawToaster(add, it.x, it.y, it.scale, flap);
      else drawToast(add, it.x, it.y, it.scale, flap);
    }
  }

  return { start, stop, isActive };
}
