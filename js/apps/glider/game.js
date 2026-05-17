// Core Glider physics + render. Plain functions over a plain state
// object — no class hierarchy. The host module in index.js owns the
// rAF + the cb-window; game.js owns the simulation + the canvas paint.
//
// Built incrementally: this commit lands physics (gravity / thrust /
// drag / wall bounce) and basic plane render. Rooms, hazards, pickups,
// transitions get layered on in subsequent commits.

import { PLANE, PLANE_W, PLANE_H, VENT } from './sprites.js';
import { ventHitbox, rectsOverlap } from './entities.js';

// ── Tuning ─────────────────────────────────────────────────────────

export const GRAVITY        = 0.12;
export const THRUST         = 0.18;
export const MAX_VX         = 3.5;
export const DRAG           = 0.985;
export const WALL_BOUNCE    = 0.35;
export const VENT_LIFT      = 0.35;        // ~3x gravity — overpowers it while overlapping

// Playfield-fixed values shared with the rendered chrome. Will move into
// a per-room descriptor when room data arrives.
export const FLOOR_Y = 320;
export const CEIL_Y  = 22;
export const WALL_W  = 4;

// ── State factory ──────────────────────────────────────────────────

export function createGame() {
  return {
    plane: { x: 60, y: 180, vx: 0, vy: 0, facing: +1 },
    // Placeholder room — replaced by the real ROOMS table in step 10.
    // One floor vent on the right so vent lift is visible immediately.
    room: {
      id: 'kitchen',
      label: 'Kitchen',
      vents: [
        { kind: 'vent', x: 460, y: FLOOR_Y - 4, w: 28 },
      ],
    },
    nowMs: 0,
  };
}

// ── Step ───────────────────────────────────────────────────────────

export function stepGame(g, dtMs, input) {
  if (dtMs > 50) dtMs = 50;     // tab-switch guard
  g.nowMs += dtMs;
  const p = g.plane;

  // Thrust — absolute axis. Facing flip is cosmetic (see index.js Space
  // handler), so left/right always pushes the same way.
  if (input.leftHeld)  p.vx -= THRUST;
  if (input.rightHeld) p.vx += THRUST;
  if (p.vx >  MAX_VX) p.vx =  MAX_VX;
  if (p.vx < -MAX_VX) p.vx = -MAX_VX;

  // Gravity + horizontal drag.
  p.vy += GRAVITY;
  p.vx *= DRAG;

  // Vent lift — applied while the plane bbox overlaps any vent column.
  const pb = { x: p.x, y: p.y, w: PLANE_W, h: PLANE_H };
  for (const v of (g.room?.vents || [])) {
    if (!rectsOverlap(pb, ventHitbox(v))) continue;
    const strength = v.strength != null ? v.strength : VENT_LIFT;
    if      (v.side === 'right') p.vx += strength;
    else if (v.side === 'left')  p.vx -= strength;
    else                          p.vy -= strength;
  }

  // Integrate.
  p.x += p.vx;
  p.y += p.vy;

  // Bounds — full room is solid; transitions arrive in step 10.
  if (p.x < WALL_W)               { p.x = WALL_W;               p.vx = -p.vx * WALL_BOUNCE; }
  if (p.x + PLANE_W > 512 - WALL_W) { p.x = 512 - WALL_W - PLANE_W; p.vx = -p.vx * WALL_BOUNCE; }
  if (p.y < CEIL_Y)               { p.y = CEIL_Y;               p.vy = -p.vy * WALL_BOUNCE; }
  if (p.y + PLANE_H > FLOOR_Y)    {
    p.y = FLOOR_Y - PLANE_H;
    if (p.vy > 0) p.vy = -p.vy * WALL_BOUNCE * 0.7;
    p.vx *= 0.92;                 // floor friction so the plane settles
  }
}

// ── Render ─────────────────────────────────────────────────────────

// Cached dither pattern. Rebuilt when the palette flips (dark mode).
let ditherPattern = null;
let ditherDark = null;

export function renderGame(g, ctx, W, H, dark) {
  const fg = dark ? '#fff' : '#000';
  const bg = dark ? '#000' : '#fff';

  // Background fill — wallpaper texture across the interior, solid bg
  // under the chrome bands so dithering doesn't show through gaps.
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ensureDither(ctx, fg, bg, dark);
  ctx.fillStyle = ditherPattern;
  ctx.fillRect(WALL_W, CEIL_Y, W - WALL_W * 2, FLOOR_Y - CEIL_Y);

  // Solid chrome bands: ceiling, floor, side walls.
  ctx.fillStyle = fg;
  ctx.fillRect(0, 0, W, CEIL_Y);
  ctx.fillRect(0, FLOOR_Y, W, H - FLOOR_Y);
  ctx.fillRect(0, 0, WALL_W, H);
  ctx.fillRect(W - WALL_W, 0, WALL_W, H);

  // Wainscoting line — thin highlight a few px below the ceiling band,
  // gives the room a hand-drawn Mac feel without extra sprites.
  ctx.fillRect(WALL_W, CEIL_Y + 18, W - WALL_W * 2, 1);

  for (const v of (g.room?.vents || [])) drawVent(ctx, v, fg);

  drawPlane(ctx, g.plane, fg);
}

function drawVent(ctx, v, color) {
  if (v.side === 'left' || v.side === 'right') {
    // Wall-mounted vent — column of horizontal slats.
    ctx.fillStyle = color;
    for (let i = 0; i < v.w; i += 2) {
      ctx.fillRect(Math.floor(v.x), Math.floor(v.y + i), 4, 1);
    }
    return;
  }
  // Floor vent — tile the VENT sprite across the configured width.
  const tileW = VENT[0].length;
  const tiles = Math.max(1, Math.ceil(v.w / tileW));
  for (let i = 0; i < tiles; i++) {
    drawSprite(ctx, VENT, v.x + i * tileW, v.y, color);
  }
  // Upward chevrons above the grille animate to read as airflow. Three
  // arrows with one suppressed per frame for a rolling effect.
  ctx.fillStyle = color;
  const cx = v.x + v.w / 2;
  const phase = Math.floor(performance.now() / 200) % 3;
  for (let k = 0; k < 3; k++) {
    if (k === phase) continue;
    const yC = v.y - 6 - k * 5;
    ctx.fillRect(Math.floor(cx - 2), Math.floor(yC), 1, 1);
    ctx.fillRect(Math.floor(cx - 1), Math.floor(yC + 1), 1, 1);
    ctx.fillRect(Math.floor(cx),     Math.floor(yC + 2), 1, 1);
    ctx.fillRect(Math.floor(cx + 1), Math.floor(yC + 1), 1, 1);
    ctx.fillRect(Math.floor(cx + 2), Math.floor(yC), 1, 1);
  }
}

function drawSprite(ctx, grid, x, y, color) {
  ctx.fillStyle = color;
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c]) ctx.fillRect(Math.floor(x + c), Math.floor(y + r), 1, 1);
    }
  }
}

function ensureDither(ctx, fg, bg, dark) {
  if (ditherPattern && ditherDark === dark) return;
  const off = document.createElement('canvas');
  off.width = 8; off.height = 8;
  const oc = off.getContext('2d');
  oc.fillStyle = bg;
  oc.fillRect(0, 0, 8, 8);
  oc.fillStyle = fg;
  // 50% checker — faithful System 7 wallpaper texture at 1x.
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if ((x + y) & 1) oc.fillRect(x, y, 1, 1);
    }
  }
  ditherPattern = ctx.createPattern(off, 'repeat');
  ditherDark = dark;
}

function drawPlane(ctx, p, color) {
  ctx.fillStyle = color;
  const flipped = p.facing < 0;
  for (let r = 0; r < PLANE.length; r++) {
    const row = PLANE[r];
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const dx = flipped ? (row.length - 1 - c) : c;
      ctx.fillRect(Math.floor(p.x + dx), Math.floor(p.y + r), 1, 1);
    }
  }
}
