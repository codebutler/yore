// Sonar sweep — a rotating ray from screen center pings windows as it
// crosses them. The ray is raycast against every obstacle's bounding
// box and stops at the nearest hit, so windows actually occlude the
// beam (the sweep is "blocked" by them just like a real radar). A
// fading blip is dropped at the hit point each frame, so over one
// rotation the silhouettes of all visible windows get traced out in
// glowing dots. A conic-gradient wake trails the current ray for the
// "scope" feel.
//
import { registerLayer, type GridDrawState, getObstacleRects } from "../../sdk/system/wallpaper.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { rgbColor } from "../../sdk/gui/toolkit.ts";
import type { CanvasConicGradientValue } from "../../sdk/gui/toolkit.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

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

interface Blip {
  x: number;
  y: number;
  time: number;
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

  function draw({ add, theme, dt: rawDt, W, H, CELL }: GridDrawState) {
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

    const wakeFraction = WAKE_ARC_RAD / (2 * Math.PI);
    const grad: CanvasConicGradientValue = {
      type: "conic-gradient",
      angle: angle - WAKE_ARC_RAD,
      center: [cx, cy],
      stops: [
        {
          offset: 0,
          color: colorPaint(
            rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], 0),
          ),
        },
        {
          offset: wakeFraction,
          color: colorPaint(
            rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], WAKE_ALPHA),
          ),
        },
        {
          offset: Math.min(1, wakeFraction + 0.001),
          color: colorPaint(
            rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], 0),
          ),
        },
        {
          offset: 1,
          color: colorPaint(
            rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], 0),
          ),
        },
      ],
    };
    add({ type: "circle", center: [cx, cy], radius: range, fill: grad });

    // The sweep line itself, clipped to the first window hit.
    add({
      type: "line",
      from: [cx, cy],
      to: [cx + dirX * nearestT, cy + dirY * nearestT],
      color: colorPaint(
        rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], SWEEP_ALPHA),
      ),
      width: 1,
    });

    // Radar center marker (+).
    add(
      {
        type: "line",
        from: [cx - CENTER_MARK_PX, cy],
        to: [cx + CENTER_MARK_PX, cy],
        color: colorPaint(
          rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], 0.7),
        ),
      },
      {
        type: "line",
        from: [cx, cy - CENTER_MARK_PX],
        to: [cx, cy + CENTER_MARK_PX],
        color: colorPaint(
          rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], 0.7),
        ),
      },
    );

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
      const col = Math.floor(b.x / CELL);
      const row = Math.floor(b.y / CELL);
      add({
        type: "rectangle",
        origin: [col * CELL + 1, row * CELL + 1],
        size: [CELL - 2, CELL - 2],
        fill: colorPaint(rgbColor(theme.crosshair[0], theme.crosshair[1], theme.crosshair[2], a)),
      });
    }
  }

  return { start, stop, isActive };
}
