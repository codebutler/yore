// Sonar's picture, drawn in its painter worker on the desktop layer. A
// rotating ray from screen center is raycast against every obstacle's
// bounding box (the page posts them: windows, taskbar, desktop icons) and
// stops at the nearest hit, so windows actually occlude the beam (the sweep
// is "blocked" by them just like a real radar). A fading blip is dropped at
// the hit point each frame, so over one rotation the silhouettes of all
// visible windows get traced out in glowing dots. A sweep-gradient wake
// trails the current ray for the "scope" feel. Update moves the ray and the
// blips; Paint draws them.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Gradient, Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import type { DesktopObstaclesMessage } from "../../sdk/system/wallpaper/worker.ts";

const SWEEP_PERIOD_S = 4; // seconds per full rotation
const WAKE_ARC_RAD = Math.PI / 3; // 60° of glowing wake behind the ray
const BLIP_LIFE_MS = 2800;
const BLIP_OFFSET_CELLS = 0.7; // pull blips toward the radar so they sit just outside window edges
const SWEEP_ALPHA = 0.45;
const WAKE_ALPHA = 0.16;
const BLIP_ALPHA = 0.95;
const CENTER_MARK_PX = 5; // half-length of the + at the radar center
const CELL = 10; // the desktop's blueprint grid

const WAKE_FRACTION = WAKE_ARC_RAD / (2 * Math.PI);
// The wake: clear, ramping to WAKE_ALPHA at the ray, then clear for the
// rest of the turn. Drawn rotated so the turn starts WAKE_ARC_RAD behind it.
const WAKE = new Paint().shader(
  Gradient.sweep(
    0,
    0,
    [
      Color.accent.withOpacity(0),
      Color.accent.withOpacity(WAKE_ALPHA),
      Color.accent.withOpacity(0),
      Color.accent.withOpacity(0),
    ],
    [0, WAKE_FRACTION, Math.min(1, WAKE_FRACTION + 0.001), 1],
  ),
);
const SWEEP = new Paint().stroke(1).color(Color.accent).alpha(SWEEP_ALPHA);
const CENTER_MARK = new Paint().stroke(1).color(Color.accent).alpha(0.7);

type Rect = readonly [left: number, top: number, right: number, bottom: number];

// Slab test — returns the smallest positive t along the ray (ox,oy) +
// t*(dx,dy) where it hits the rect, or Infinity if no hit. Handles the
// degenerate case where the ray is parallel to an axis.
function raycastRect(ox: number, oy: number, dx: number, dy: number, rect: Rect) {
  const [left, top, right, bottom] = rect;
  let tNear = -Infinity;
  let tFar = Infinity;
  if (Math.abs(dx) < 1e-9) {
    if (ox < left || ox > right) return Infinity;
  } else {
    let t1 = (left - ox) / dx;
    let t2 = (right - ox) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tNear = Math.max(tNear, t1);
    tFar = Math.min(tFar, t2);
  }
  if (Math.abs(dy) < 1e-9) {
    if (oy < top || oy > bottom) return Infinity;
  } else {
    let t1 = (top - oy) / dy;
    let t2 = (bottom - oy) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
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

// This worker is one run of the wallpaper: its module scope is the instance.
let obstacles: readonly Rect[] = [];
let paused = false;
let angle = 0;
let blips: Blip[] = [];
let nearestT = 0;
let now = 0;
// The screen's size, from the last Paint (Update has no painter).
let width = 0;
let height = 0;

// The page's messages: the desktop's obstacles, and Space's pause toggle.
function kindOf(data: unknown): unknown {
  return typeof data === "object" && data !== null ? (data as { kind?: unknown }).kind : undefined;
}

workerCanvas()
  .onMessage((data) => {
    const kind = kindOf(data);
    if (kind === "obstacles") obstacles = (data as DesktopObstaclesMessage).rects;
    else if (kind === "pause") paused = !paused;
  })
  .onUpdate(({ elapsed, now: time }) => {
    now = time;
    if (!width) return;
    const dt = paused ? 0 : elapsed;
    const cx = width / 2;
    const cy = height / 2;
    const range = Math.hypot(width, height);

    angle += ((2 * Math.PI) / SWEEP_PERIOD_S) * dt;
    if (angle >= 2 * Math.PI) angle -= 2 * Math.PI;

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    // Cast the ray; closest obstacle hit stops the beam.
    nearestT = range;
    for (const rect of obstacles) {
      const t = raycastRect(cx, cy, dirX, dirY, rect);
      if (t > 0 && t < nearestT) nearestT = t;
    }

    // Drop a blip at the hit point (pulled slightly inward toward the
    // radar so it lands just outside the window's edge instead of being
    // half-occluded by the window's pixels).
    if (nearestT < range) {
      const hitT = Math.max(0, nearestT - BLIP_OFFSET_CELLS * CELL);
      blips.push({ x: cx + dirX * hitT, y: cy + dirY * hitT, time: now });
    }

    // Blips fade by age (paused or not) and go once they are spent.
    blips = blips.filter((b) => now - b.time <= BLIP_LIFE_MS);
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    p.clear();
    const cx = width / 2;
    const cy = height / 2;
    const range = Math.hypot(width, height);

    // The wake, a full-screen disc whose sweep gradient starts behind the ray.
    p.save();
    p.translate(cx, cy);
    p.rotate(((angle - WAKE_ARC_RAD) * 180) / Math.PI);
    p.drawCircle(0, 0, range, WAKE);
    p.restore();

    // The sweep line itself, clipped to the first window hit.
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const reach = nearestT || range;
    p.drawLine(cx, cy, cx + dirX * reach, cy + dirY * reach, SWEEP);

    // Radar center marker (+).
    p.drawLine(cx - CENTER_MARK_PX, cy, cx + CENTER_MARK_PX, cy, CENTER_MARK);
    p.drawLine(cx, cy - CENTER_MARK_PX, cx, cy + CENTER_MARK_PX, CENTER_MARK);

    // Blips, snapped to grid and faded by age. Multi-frame accumulation
    // along the same edge traces the visible silhouette of each window.
    for (const b of blips) {
      const age = now - b.time;
      const a = Math.max(0, 1 - age / BLIP_LIFE_MS) * BLIP_ALPHA;
      const col = Math.floor(b.x / CELL);
      const row = Math.floor(b.y / CELL);
      p.drawRect(
        col * CELL + 1,
        row * CELL + 1,
        CELL - 2,
        CELL - 2,
        new Paint().color(Color.accent).alpha(a),
      );
    }
  });
