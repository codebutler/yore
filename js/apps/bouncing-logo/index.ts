// Saver-only visual. DVD-bouncer treatment of this machine's net-fs
// hostname against the desktop black. Registers a canvas-grid layer.
// Position is rounded to whole pixels each frame (sharp text, no
// sub-pixel blur) but NOT snapped to the 10 px blueprint cell — at
// 80 px/s that snap caused visible stutter every ~7 frames. Smooth
// motion wins over grid fidelity here because the desktop grid is
// gone in saver mode anyway.

import { registerLayer } from "../../../sdk/system/wallpaper/internal/canvas-grid.ts";
import { getIdentity } from "../../../sdk/system/neighbors/identity.ts";
import type { GridDrawState } from "../../../sdk/system/wallpaper/internal/canvas-grid.ts";
import { rgbColor } from "../../../sdk/gui/toolkit.ts";

const FONT_PX = 64;
const SPEED = 80; // px/sec on both axes
const FLASH_MS = 220; // corner-hit flash
const COLORS = [
  [120, 200, 255],
  [180, 140, 255],
  [255, 180, 120],
  [120, 255, 200],
  [255, 220, 120],
  [255, 140, 200],
];

interface LogoPos {
  x: number;
  vx: number;
  y: number;
  vy: number;
  colorIdx: number;
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let pos: LogoPos | null = null; // { x, y, vx, vy, colorIdx }
  let flashUntil = 0;
  // Held by reference so a hostname change via Sharing settings (which
  // mutates the cached identity record in place) is visible mid-bounce.
  let identity: { hostname: string } | null = null;

  function start() {
    if (active) return;
    active = true;
    pos = {
      x: 100,
      y: 100,
      vx: SPEED * (Math.random() < 0.5 ? -1 : 1),
      vy: SPEED * (Math.random() < 0.5 ? -1 : 1),
      colorIdx: 0,
    };
    flashUntil = 0;
    identity = { hostname: "Yore" };
    getIdentity()
      .then((id) => {
        identity = id as { hostname: string };
      })
      .catch(() => {});
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    pos = null;
  }

  function isActive() {
    return active;
  }

  function draw({ add, measureText, dt, W, H }: GridDrawState) {
    if (!pos || !identity) return;
    const text = identity.hostname;

    const w = measureText(text, FONT_PX);
    const h = FONT_PX * 1.2;

    pos.x += pos.vx * dt;
    pos.y += pos.vy * dt;

    let hitH = false,
      hitV = false;
    if (pos.x < 0) {
      pos.x = 0;
      pos.vx = Math.abs(pos.vx);
      hitH = true;
    }
    if (pos.x + w > W) {
      pos.x = W - w;
      pos.vx = -Math.abs(pos.vx);
      hitH = true;
    }
    if (pos.y < 0) {
      pos.y = 0;
      pos.vy = Math.abs(pos.vy);
      hitV = true;
    }
    if (pos.y + h > H) {
      pos.y = H - h;
      pos.vy = -Math.abs(pos.vy);
      hitV = true;
    }
    if (hitH || hitV) pos.colorIdx = (pos.colorIdx + 1) % COLORS.length;
    if (hitH && hitV) flashUntil = performance.now() + FLASH_MS;

    // Round to whole pixels (crisp text) but don't snap to the 10 px
    // CELL — that snap caused visible stutter at this speed.
    const sx = Math.round(pos.x);
    const sy = Math.round(pos.y);

    const c = COLORS[pos.colorIdx];
    add({
      type: "text",
      at: [sx, sy],
      text,
      color: rgbColor(c[0], c[1], c[2]),
      size: FONT_PX,
      family: "display",
      baseline: "top",
      shadow: { color: rgbColor(c[0], c[1], c[2]), blur: 12 },
    });

    const now = performance.now();
    if (now < flashUntil) {
      const a = (flashUntil - now) / FLASH_MS;
      add({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: rgbColor(255, 255, 255, a * 0.8),
      });
    }
  }

  return { start, stop, isActive };
}
