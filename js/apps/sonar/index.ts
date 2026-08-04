// Sonar sweep — a rotating ray from screen center pings windows as it
// crosses them. The ray is raycast against every obstacle's bounding
// box and stops at the nearest hit, so windows actually occlude the
// beam (the sweep is "blocked" by them just like a real radar). A
// fading blip is dropped at the hit point each frame, so over one
// rotation the silhouettes of all visible windows get traced out in
// glowing dots. A conic-gradient wake trails the current ray for the
// "scope" feel.
//
// DOM-free: ctx passed as unknown, cast to OffscreenCanvasRenderingContext2D
// (webworker-lib type legal under no-DOM gate).

import { registerLayer } from "../../canvas-grid.ts";
import { pushHandler } from "../../keyboard.ts";
import { getObstacleRects } from "../../desktop-obstacles.ts";

const SWEEP_PERIOD_S = 4; // seconds per full rotation
const WAKE_ARC_RAD = Math.PI / 3; // 60° of glowing wake behind the ray
const BLIP_LIFE_MS = 2800;
const BLIP_OFFSET_CELLS = 0.7; // pull blips toward the radar so they sit just outside window edges
const SWEEP_ALPHA = 0.45;
const WAKE_ALPHA = 0.16;
const BLIP_ALPHA = 0.95;
const CENTER_MARK_PX = 5; // half-length of the + at the radar center

// Slab test — returns the smallest positive t along the ray (ox,oy) +
// t*(dx,dy) where it hits the rect, or Infinity if no hit. Handles the
// degenerate case where the ray is parallel to an axis.
function raycastRect(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  rect: { left: number; top: number; right: number; bottom: number },
) {
  let tNear = -Infinity;
  let tFar = Infinity;
  if (Math.abs(dx) < 1e-9) {
    if (ox < rect.left || ox > rect.right) return Infinity;
  } else {
    let t1 = (rect.left - ox) / dx;
    let t2 = (rect.right - ox) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tNear = Math.max(tNear, t1);
    tFar = Math.min(tFar, t2);
  }
  if (Math.abs(dy) < 1e-9) {
    if (oy < rect.top || oy > rect.bottom) return Infinity;
  } else {
    let t1 = (rect.top - oy) / dy;
    let t2 = (rect.bottom - oy) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tNear = Math.max(tNear, t1);
    tFar = Math.min(tFar, t2);
  }
  if (tNear > tFar || tFar < 0) return Infinity;
  return tNear > 0 ? tNear : tFar; // tNear if outside the rect, tFar if inside
}

function rgba(c: number[], a: number) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

interface Blip {
  x: number;
  y: number;
  time: number;
}

interface LayerFrame {
  ctx: unknown;
  theme: { crosshair: number[] };
  dt: number;
  W: number;
  H: number;
  CELL: number;
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let paused = false;
  let angle = 0;
  let blips: Blip[] = [];

  function start() {
    if (active) return;
    active = true;
    angle = 0;
    blips = [];
    paused = false;
    unregisterKey = pushHandler("sonar", (e: { key: string }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        paused = !paused;
        return true;
      }
      return false;
    });
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    blips = [];
  }

  function isActive() {
    return active;
  }

  function draw({ ctx: ctxUntyped, theme, dt: rawDt, W, H, CELL }: LayerFrame) {
    // Cast ctx to webworker-lib type (legal under no-DOM gate)
    const ctx = ctxUntyped as OffscreenCanvasRenderingContext2D;
    const dt = paused ? 0 : rawDt;
    const now = performance.now();
    const cx = W / 2;
    const cy = H / 2;
    const range = Math.hypot(W, H);

    angle += ((2 * Math.PI) / SWEEP_PERIOD_S) * dt;
    if (angle >= 2 * Math.PI) angle -= 2 * Math.PI;

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    // Cast the ray; closest obstacle hit stops the beam.
    let nearestT = range;
    const obstacles = getObstacleRects();
    for (let i = 0; i < obstacles.length; i++) {
      const t = raycastRect(cx, cy, dirX, dirY, obstacles[i]);
      if (t > 0 && t < nearestT) nearestT = t;
    }

    // Drop a blip at the hit point (pulled slightly inward toward the
    // radar so it lands just outside the window's edge instead of being
    // half-occluded by the window's pixels).
    if (nearestT < range) {
      const offset = BLIP_OFFSET_CELLS * CELL;
      const hitT = Math.max(0, nearestT - offset);
      blips.push({ x: cx + dirX * hitT, y: cy + dirY * hitT, time: now });
    }

    // Conic-gradient wake behind the ray. Modern browsers; fall back to
    // skipping the wake on older ones (the sweep line + blips still read
    // as a radar).
    if (typeof ctx.createConicGradient === "function") {
      const wakeFraction = WAKE_ARC_RAD / (2 * Math.PI);
      const grad = ctx.createConicGradient(angle - WAKE_ARC_RAD, cx, cy);
      grad.addColorStop(0, rgba(theme.crosshair, 0));
      grad.addColorStop(wakeFraction, rgba(theme.crosshair, WAKE_ALPHA));
      grad.addColorStop(Math.min(1, wakeFraction + 0.001), rgba(theme.crosshair, 0));
      grad.addColorStop(1, rgba(theme.crosshair, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, range, 0, 2 * Math.PI);
      ctx.fill();
    }

    // The sweep line itself, clipped to the first window hit.
    ctx.strokeStyle = rgba(theme.crosshair, SWEEP_ALPHA);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + dirX * nearestT, cy + dirY * nearestT);
    ctx.stroke();

    // Radar center marker (+).
    ctx.strokeStyle = rgba(theme.crosshair, 0.7);
    ctx.beginPath();
    ctx.moveTo(cx - CENTER_MARK_PX, cy);
    ctx.lineTo(cx + CENTER_MARK_PX, cy);
    ctx.moveTo(cx, cy - CENTER_MARK_PX);
    ctx.lineTo(cx, cy + CENTER_MARK_PX);
    ctx.stroke();

    // Blips, snapped to grid and faded by age. Multi-frame accumulation
    // along the same edge traces the visible silhouette of each window.
    for (let i = blips.length - 1; i >= 0; i--) {
      const b = blips[i];
      const age = now - b.time;
      if (age > BLIP_LIFE_MS) {
        blips.splice(i, 1);
        continue;
      }
      const a = (1 - age / BLIP_LIFE_MS) * BLIP_ALPHA;
      ctx.fillStyle = rgba(theme.crosshair, a);
      const col = Math.floor(b.x / CELL);
      const row = Math.floor(b.y / CELL);
      ctx.fillRect(col * CELL + 1, row * CELL + 1, CELL - 2, CELL - 2);
    }
  }

  return { start, stop, isActive };
}
