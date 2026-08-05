// Core Glider physics + render. Plain functions over a plain state
// object — no class hierarchy. The host module in index.js owns the
// rAF + the yore-window; game.js owns the simulation + the canvas paint.
//
// Built incrementally: this commit lands physics (gravity / thrust /
// drag / wall bounce) and basic plane render. Rooms, hazards, pickups,
// transitions get layered on in subsequent commits.

import {
  PLANE,
  PLANE_W,
  PLANE_H,
  VENT,
  CANDLE_BODY,
  CANDLE_FLAME,
  OUTLET,
  SPARK_TIP,
  DRIP_HEAD,
  DROPLET,
  SPLASH,
  CLOCK,
  BATTERY,
  BALLOON,
  RUBBERBAND,
} from "./sprites.ts";
import {
  ventHitbox,
  rectsOverlap,
  tickCandle,
  candleFlameHitbox,
  tickOutlet,
  outletSparkHitbox,
  OUTLET_SPARK_LEN,
  tickDrip,
  dripHitbox,
  tickClock,
  clockHitbox,
  pickupHitbox,
} from "./entities.ts";
import { ROOMS, START_ROOM_ID, spawnFor } from "./rooms.ts";

// ── Types ──────────────────────────────────────────────────────────
// One shared shape for the game state — every step/render helper takes
// the same object, so the type lives here rather than being re-inferred
// per function.

export interface Plane {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
}

export interface Hazard {
  kind: string;
  x: number;
  y: number;
  dir?: number;
  minX?: number;
  maxX?: number;
  _phase?: number;
  _frame?: number;
  _active?: boolean;
  _sparkFrame?: number;
  _dropY?: number | null;
  _splashing?: boolean;
  _splashFrame?: number;
  _splashUntil?: number;
}

export interface Pickup {
  kind: string;
  x: number;
  y: number;
  taken: boolean;
}

export interface Vent {
  kind: string;
  x: number;
  y: number;
  w: number;
  strength?: number;
  side?: string;
}

export interface Room {
  id: string;
  label: string;
  spawn: { x: number; y: number };
  exits: { left?: string; right?: string; up?: string; down?: string };
  hazards: Hazard[];
  pickups: Pickup[];
  vents: Vent[];
  goal?: boolean;
}

export interface GliderState {
  rooms: Record<string, Room>;
  roomId: string;
  room: Room;
  plane: Plane;
  lives: number;
  score: number;
  phase: string;
  deathT: number;
  transT: number;
  transTo: string | null;
  transEntrySide: string | null;
  balloonUntil: number;
  nowMs: number;
  _ventFxAt?: number;
}

type Box = { x: number; y: number; w: number; h: number };
type SpriteGrid = readonly (readonly number[])[];

// ── Tuning ─────────────────────────────────────────────────────────

export const GRAVITY = 0.12;
export const THRUST = 0.18;
export const MAX_VX = 3.5;
export const DRAG = 0.985;
export const WALL_BOUNCE = 0.35;
export const VENT_LIFT = 0.35; // ~3x gravity — overpowers it while overlapping
export const DEATH_MS = 600; // brief death-flop before respawn
export const BALLOON_LIFT = 0.12; // exactly cancels gravity while active
export const BALLOON_MS = 4000; // anti-gravity duration on pickup
export const MAX_LIVES = 5; // battery hard-cap
export const TRANSITION_MS = 200; // room cross-fade duration

// Playfield-fixed values shared with the rendered chrome. Will move into
// a per-room descriptor when room data arrives.
export const FLOOR_Y = 320;
export const CEIL_Y = 22;
export const WALL_W = 4;

// ── State factory ──────────────────────────────────────────────────

export function createGame(): GliderState {
  // Deep-clone the rooms table so mutable runtime state (taken pickups,
  // clock positions, drip phases) doesn't leak between games.
  const rooms = cloneRooms(ROOMS);
  const room = rooms[START_ROOM_ID];
  const sp = spawnFor(room);
  const g: GliderState = {
    rooms,
    roomId: START_ROOM_ID,
    room,
    plane: { x: sp.x, y: sp.y, vx: 0, vy: 0, facing: +1 },
    lives: 3,
    score: 0,
    phase: "playing", // 'playing' | 'dying' | 'transitioning' | 'won' | 'lost'
    deathT: 0,
    transT: 0,
    transTo: null,
    transEntrySide: null,
    balloonUntil: 0,
    nowMs: 0,
  };
  return g;
}

function cloneRooms(src: unknown): Record<string, Room> {
  // Rooms only contain plain JSON-y data — strings, numbers, booleans,
  // arrays of literal objects. JSON round-trip is the simplest safe clone.
  return JSON.parse(JSON.stringify(src));
}

// ── Step ───────────────────────────────────────────────────────────

// Optional fx callback — accepts ('vent'|'pickup'|'balloon'|'hit'|
// 'transition'|'win'|'lose'). game.js never imports the audio module
// directly so it stays testable + reusable.
export function stepGame(
  g: GliderState,
  dtMs: number,
  input: { leftHeld: boolean; rightHeld: boolean },
  onPhaseChange?: (phase: string) => void,
  fx?: (name: string) => void,
) {
  if (dtMs > 50) dtMs = 50; // tab-switch guard
  g.nowMs += dtMs;
  const p = g.plane;

  // Hazards always tick so flames keep flickering through the death
  // animation, the overlay, etc.
  tickRoomHazards(g.room, g.nowMs);

  if (g.phase === "dying") {
    g.deathT += dtMs;
    // Plane flops downward — readable death animation.
    p.vy += GRAVITY * 0.5;
    p.vx *= 0.92;
    p.x += p.vx;
    p.y += p.vy;
    if (g.deathT >= DEATH_MS) respawnAfterDeath(g, onPhaseChange, fx);
    return;
  }

  if (g.phase === "transitioning") {
    g.transT += dtMs;
    if (g.transT >= TRANSITION_MS) finishTransition(g);
    return;
  }

  if (g.phase !== "playing") return;

  // Thrust — absolute axis. Facing flip is cosmetic (see index.js Space
  // handler), so left/right always pushes the same way.
  if (input.leftHeld) p.vx -= THRUST;
  if (input.rightHeld) p.vx += THRUST;
  if (p.vx > MAX_VX) p.vx = MAX_VX;
  if (p.vx < -MAX_VX) p.vx = -MAX_VX;

  // Gravity (cancelled while a balloon is active) + horizontal drag.
  if (g.nowMs < g.balloonUntil) {
    p.vy += GRAVITY - BALLOON_LIFT; // == 0; plane drifts neutrally
  } else {
    p.vy += GRAVITY;
  }
  p.vx *= DRAG;

  // Vent lift — applied while the plane bbox overlaps any vent column.
  // Whoosh fx fires once per overlap window (250ms re-arm) so it doesn't
  // machine-gun while the plane sits over the grille.
  const pb = { x: p.x, y: p.y, w: PLANE_W, h: PLANE_H };
  let onVent = false;
  for (const v of g.room?.vents || []) {
    if (!rectsOverlap(pb, ventHitbox(v))) continue;
    onVent = true;
    const strength = v.strength != null ? v.strength : VENT_LIFT;
    if (v.side === "right") p.vx += strength;
    else if (v.side === "left") p.vx -= strength;
    else p.vy -= strength;
  }
  if (onVent && fx && g.nowMs - (g._ventFxAt || 0) > 250) {
    fx("vent");
    g._ventFxAt = g.nowMs;
  }

  // Integrate.
  p.x += p.vx;
  p.y += p.vy;

  // Bounds — exits trigger transitions; missing exits bounce.
  const prevPhase = g.phase;
  resolveBoundsOrTransition(g);
  // Re-read via a widened binding — resolveBoundsOrTransition mutates
  // g.phase, which TS's narrowing from the guard above can't see.
  const phaseNow: string = g.phase;
  if (phaseNow === "transitioning" && prevPhase === "playing" && fx) fx("transition");
  if (phaseNow !== "playing") return;

  // Pickups (before hazards so a battery picked up on the same frame as
  // a death doesn't get burned).
  const planeBox = { x: p.x, y: p.y, w: PLANE_W, h: PLANE_H };
  checkPickups(g, planeBox, fx);

  // Hazard collision — single death per frame.
  if (checkHazardCollision(g, planeBox)) {
    if (fx) fx("hit");
    triggerDeath(g);
    return;
  }

  // Win check — touching down in the goal room ends the run. Requires
  // the plane to be near the floor with a small vertical velocity so
  // momentum from a vent ride doesn't trigger a flyby win.
  if (g.room?.goal) {
    if (p.y >= FLOOR_Y - PLANE_H - 2 && Math.abs(p.vy) < 2) {
      g.phase = "won";
      if (fx) fx("win");
      if (onPhaseChange) onPhaseChange("won");
    }
  }
}

function checkPickups(g: GliderState, pb: Box, fx?: (name: string) => void) {
  for (const p of g.room.pickups || []) {
    if (p.taken) continue;
    if (!rectsOverlap(pb, pickupHitbox(p))) continue;
    p.taken = true;
    if (p.kind === "rubberband") {
      g.score += 100;
      if (fx) fx("pickup");
    } else if (p.kind === "battery") {
      g.score += 500;
      if (g.lives < MAX_LIVES) g.lives += 1;
      if (fx) fx("pickup");
    } else if (p.kind === "balloon") {
      g.balloonUntil = g.nowMs + BALLOON_MS;
      if (fx) fx("balloon");
    }
  }
}

function resolveBoundsOrTransition(g: GliderState) {
  const p = g.plane;
  const exits = g.room?.exits || {};

  if (p.x < WALL_W) {
    if (exits.left) {
      beginTransition(g, exits.left, "right");
      return;
    }
    p.x = WALL_W;
    p.vx = -p.vx * WALL_BOUNCE;
  } else if (p.x + PLANE_W > 512 - WALL_W) {
    if (exits.right) {
      beginTransition(g, exits.right, "left");
      return;
    }
    p.x = 512 - WALL_W - PLANE_W;
    p.vx = -p.vx * WALL_BOUNCE;
  }

  if (p.y < CEIL_Y) {
    if (exits.up) {
      beginTransition(g, exits.up, "down");
      return;
    }
    p.y = CEIL_Y;
    p.vy = -p.vy * WALL_BOUNCE;
  }

  if (p.y + PLANE_H > FLOOR_Y) {
    if (exits.down) {
      beginTransition(g, exits.down, "up");
      return;
    }
    p.y = FLOOR_Y - PLANE_H;
    if (p.vy > 0) p.vy = -p.vy * WALL_BOUNCE * 0.7;
    p.vx *= 0.92;
  }
}

function beginTransition(g: GliderState, toId: string, entrySide: string) {
  if (!g.rooms[toId]) return;
  g.phase = "transitioning";
  g.transT = 0;
  g.transTo = toId;
  g.transEntrySide = entrySide;
}

function finishTransition(g: GliderState) {
  const toId = g.transTo;
  const entrySide = g.transEntrySide;
  const incoming = { x: g.plane.x, y: g.plane.y, vx: g.plane.vx, vy: g.plane.vy };
  g.roomId = toId ?? g.roomId;
  g.room = g.rooms[g.roomId];
  // Plane enters from the opposite side at preserved perpendicular y/x.
  switch (entrySide) {
    case "left":
      g.plane.x = WALL_W + 2;
      g.plane.y = clampY(incoming.y);
      g.plane.vx = Math.max(0.5, incoming.vx);
      g.plane.vy = incoming.vy * 0.5;
      break;
    case "right":
      g.plane.x = 512 - WALL_W - PLANE_W - 2;
      g.plane.y = clampY(incoming.y);
      g.plane.vx = Math.min(-0.5, incoming.vx);
      g.plane.vy = incoming.vy * 0.5;
      break;
    case "down":
      g.plane.x = clampX(incoming.x);
      g.plane.y = FLOOR_Y - PLANE_H - 2;
      g.plane.vx = incoming.vx * 0.7;
      g.plane.vy = Math.min(-1.5, incoming.vy);
      break;
    case "up":
      g.plane.x = clampX(incoming.x);
      g.plane.y = CEIL_Y + 2;
      g.plane.vx = incoming.vx * 0.7;
      g.plane.vy = Math.max(1, incoming.vy);
      break;
  }
  g.phase = "playing";
  g.transTo = null;
  g.transEntrySide = null;
}

function clampX(x: number) {
  return Math.max(WALL_W + 2, Math.min(512 - WALL_W - PLANE_W - 2, x));
}
function clampY(y: number) {
  return Math.max(CEIL_Y + 2, Math.min(FLOOR_Y - PLANE_H - 2, y));
}

function tickRoomHazards(room: Room | null | undefined, now: number) {
  if (!room) return;
  for (const h of room.hazards || []) {
    if (h.kind === "candle") tickCandle(h, now);
    else if (h.kind === "outlet") tickOutlet(h, now);
    else if (h.kind === "drip") tickDrip(h, now, FLOOR_Y);
    else if (h.kind === "clock") tickClock(h);
  }
}

function checkHazardCollision(g: GliderState, pb: Box) {
  for (const h of g.room.hazards || []) {
    if (h.kind === "candle" && rectsOverlap(pb, candleFlameHitbox(h))) return true;
    if (h.kind === "outlet") {
      const sb = outletSparkHitbox(h);
      if (sb && rectsOverlap(pb, sb)) return true;
    }
    if (h.kind === "drip") {
      const db = dripHitbox(h);
      if (db && rectsOverlap(pb, db)) return true;
    }
    if (h.kind === "clock" && rectsOverlap(pb, clockHitbox(h))) return true;
  }
  return false;
}

function triggerDeath(g: GliderState) {
  g.phase = "dying";
  g.deathT = 0;
  g.plane.vx *= 0.3;
  g.plane.vy = -1.5;
}

function respawnAfterDeath(
  g: GliderState,
  onPhaseChange?: (phase: string) => void,
  fx?: (name: string) => void,
) {
  g.lives -= 1;
  if (g.lives <= 0) {
    g.phase = "lost";
    if (fx) fx("lose");
    if (onPhaseChange) onPhaseChange("lost");
    return;
  }
  // Pickups reset per life — matches the original Glider's behaviour;
  // keeps every room playable repeatedly through the run.
  for (const p of g.room.pickups || []) p.taken = false;
  const sp = g.room.spawn || { x: 60, y: 180 };
  g.plane.x = sp.x;
  g.plane.y = sp.y;
  g.plane.vx = 0;
  g.plane.vy = 0;
  g.plane.facing = +1;
  g.balloonUntil = 0;
  g.phase = "playing";
}

// ── Render ─────────────────────────────────────────────────────────

// Cached dither pattern. Rebuilt when the palette flips (dark mode).
let ditherPattern: CanvasPattern | null = null;
let ditherDark: boolean | null = null;

export function renderGame(
  g: GliderState,
  ctx: OffscreenCanvasRenderingContext2D,
  W: number,
  H: number,
  dark: boolean,
) {
  const fg = dark ? "#fff" : "#000";
  const bg = dark ? "#000" : "#fff";

  // Background fill — wallpaper texture across the interior, solid bg
  // under the chrome bands so dithering doesn't show through gaps.
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Draw dithered pattern in the interior region — a tiled CanvasPattern
  // (built once per palette, from a canvas-origin-anchored 8x8 tile) rather
  // than looping per-dot: tiling from the CANVAS origin keeps dot rows at
  // the same absolute y as the pre-port fillRect loop (a region-anchored
  // loop shifts every row by the region's own offset from the origin), and
  // one fillRect per frame replaces ~9,600 of them at 60fps.
  ensureDither(ctx, fg, bg, dark);
  ctx.fillStyle = ditherPattern ?? bg;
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

  for (const v of g.room?.vents || []) drawVent(ctx, v, fg);
  for (const p of g.room?.pickups || []) drawPickup(ctx, p, fg);
  for (const h of g.room?.hazards || []) drawHazard(ctx, h, fg);

  drawPlane(ctx, g.plane, fg, g.nowMs < g.balloonUntil);

  // Room transition cross-fade — solid bg overlay that peaks at the
  // midpoint so the swap from old → new room reads as a flash.
  if (g.phase === "transitioning") {
    const t = Math.min(1, g.transT / TRANSITION_MS);
    const alpha = t < 0.5 ? t * 2 : (1 - t) * 2;
    ctx.fillStyle = bg;
    ctx.globalAlpha = alpha;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }
}

function drawPickup(ctx: OffscreenCanvasRenderingContext2D, p: Pickup, fg: string) {
  if (p.taken) return;
  if (p.kind === "battery") drawSprite(ctx, BATTERY, p.x, p.y, fg);
  else if (p.kind === "balloon") drawSprite(ctx, BALLOON, p.x, p.y, fg);
  else if (p.kind === "rubberband") drawSprite(ctx, RUBBERBAND, p.x, p.y, fg);
}

function drawHazard(ctx: OffscreenCanvasRenderingContext2D, h: Hazard, fg: string) {
  if (h.kind === "candle") {
    drawSprite(ctx, CANDLE_BODY, h.x - 2, h.y - 7, fg);
    const flame = CANDLE_FLAME[h._frame || 0];
    drawSprite(ctx, flame, h.x - 2, h.y - 11, fg);
  } else if (h.kind === "clock") {
    drawSprite(ctx, CLOCK, h.x, h.y - 10, fg);
  } else if (h.kind === "drip") {
    drawSprite(ctx, DRIP_HEAD, h.x - 2, h.y, fg);
    if (h._dropY != null) {
      drawSprite(ctx, DROPLET, h.x - 1, h._dropY, fg);
    } else if (h._splashing) {
      // Splash burst sits just above the floor line; on a 1-bit screen
      // bleeding into the floor band is fine.
      const sp = SPLASH[h._splashFrame || 0];
      drawSprite(ctx, sp, h.x - 2, FLOOR_Y - 2, fg);
    }
  } else if (h.kind === "outlet") {
    // Plate sits centered on the wall mount point (y - 5 raises it so
    // the centerline of the 10px plate aligns with `y`).
    drawSprite(ctx, OUTLET, h.x, h.y - 5, fg);
    if (h._active) {
      // Crackle bolt — alternating-row dots out to `OUTLET_SPARK_LEN`,
      // with a sparkly tip glyph at the far end.
      const yC = h.y + 4;
      const len = OUTLET_SPARK_LEN;
      const startX = (h.dir ?? 0) > 0 ? h.x + 8 : h.x - len;
      ctx.fillStyle = fg;
      for (let i = 0; i < len; i += 2) {
        const offY = ((h._sparkFrame || 0) + i) & 1 ? -1 : 1;
        ctx.fillRect(Math.floor(startX + i), Math.floor(yC + offY), 1, 1);
      }
      const tipX = (h.dir ?? 0) > 0 ? startX + len - 3 : startX;
      drawSprite(ctx, SPARK_TIP, tipX, yC - 1, fg);
    }
  }
}

function drawVent(ctx: OffscreenCanvasRenderingContext2D, v: Vent, color: string) {
  if (v.side === "left" || v.side === "right") {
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
    ctx.fillRect(Math.floor(cx), Math.floor(yC + 2), 1, 1);
    ctx.fillRect(Math.floor(cx + 1), Math.floor(yC + 1), 1, 1);
    ctx.fillRect(Math.floor(cx + 2), Math.floor(yC), 1, 1);
  }
}

function drawSprite(
  ctx: OffscreenCanvasRenderingContext2D,
  grid: SpriteGrid,
  x: number,
  y: number,
  color: string,
) {
  ctx.fillStyle = color;
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c]) ctx.fillRect(Math.floor(x + c), Math.floor(y + r), 1, 1);
    }
  }
}

// Build (and cache) the dither tile as a repeating CanvasPattern — a sparse
// dot grid, one pixel per 4x4 cell (~6% coverage), enough to read as
// patterned wall without drowning the furniture/hazards/plane drawn over it.
// `OffscreenCanvas` (not `document.createElement("canvas")`) so this stays
// DOM-free under the no-DOM gate; `createPattern`'s own tiling always starts
// at the destination canvas's origin, which is what keeps dot rows aligned
// across the ceiling/floor bands regardless of the fillRect region's offset.
function ensureDither(
  ctx: OffscreenCanvasRenderingContext2D,
  fg: string,
  bg: string,
  dark: boolean,
) {
  if (ditherPattern && ditherDark === dark) return;
  const off = new OffscreenCanvas(8, 8);
  const oc = off.getContext("2d");
  if (!oc) return;
  oc.fillStyle = bg;
  oc.fillRect(0, 0, 8, 8);
  oc.fillStyle = fg;
  for (let y = 0; y < 8; y += 4) {
    for (let x = 0; x < 8; x += 4) {
      oc.fillRect(x, y, 1, 1);
    }
  }
  ditherPattern = ctx.createPattern(off, "repeat");
  ditherDark = dark;
}

function drawPlane(
  ctx: OffscreenCanvasRenderingContext2D,
  p: Plane,
  color: string,
  balloonActive: boolean,
) {
  ctx.fillStyle = color;
  const flipped = p.facing < 0;
  for (let r = 0; r < PLANE.length; r++) {
    const row = PLANE[r];
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const dx = flipped ? row.length - 1 - c : c;
      ctx.fillRect(Math.floor(p.x + dx), Math.floor(p.y + r), 1, 1);
    }
  }
  // Small floating dot above the plane while a balloon is carrying it
  // — gives the player visual feedback for the anti-gravity window.
  if (balloonActive) {
    ctx.fillRect(Math.floor(p.x + PLANE_W / 2), Math.floor(p.y - 4), 2, 2);
  }
}
