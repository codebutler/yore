// Saver-only visual. DVD-bouncer treatment of this machine's net-fs
// hostname against the desktop black. Registers a canvas-grid layer.
// Position is rounded to whole pixels each frame (sharp text, no
// sub-pixel blur) but NOT snapped to the 10 px blueprint cell — at
// 80 px/s that snap caused visible stutter every ~7 frames. Smooth
// motion wins over grid fidelity here because the desktop grid is
// gone in saver mode anyway.

import { registerLayer } from "../../canvas-grid.ts";
import { getIdentity } from "../../net-fs/identity.ts";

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

  function draw({ ctx: ctxUntyped, dt, W, H }: { ctx: unknown; dt: number; W: number; H: number }) {
    if (!pos || !identity) return;
    // Cast ctx to webworker-lib type (legal under no-DOM gate)
    const ctx = ctxUntyped as OffscreenCanvasRenderingContext2D;
    const text = identity.hostname;

    ctx.font = `${FONT_PX}px Workbench, "Bitcount Single Ink", "Share Tech Mono", monospace`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const w = ctx.measureText(text).width;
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
    ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = 12;
    ctx.fillText(text, sx, sy);
    ctx.shadowBlur = 0;

    const now = performance.now();
    if (now < flashUntil) {
      const a = (flashUntil - now) / FLASH_MS;
      ctx.fillStyle = `rgba(255,255,255,${a * 0.8})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  return { start, stop, isActive };
}
