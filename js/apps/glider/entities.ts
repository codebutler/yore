// Hazard / pickup / vent definitions. Each entity stored on a room is a
// plain object with `kind` + position + per-kind state. Tick + collision
// behaviour is driven by the kind-specific helpers below.
//
// Coordinates are room-local pixels (top-left origin, 512x342 playfield).
// Hitboxes returned by *Hitbox() are AABBs the collision step intersects
// with the plane bbox.

import { Vent } from "./game";

import { Pickup } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

import { Hazard } from "./game";

// ── Hazards ────────────────────────────────────────────────────────

// Candle: { kind:'candle', x, y } — y is the floor-line where the wax
// base sits; sprite extends upward. Flame hitbox sits above the body
// and flickers every ~120ms. Hitting the flame costs a life.
export function tickCandle(h: Hazard, now: number) {
  h._frame = Math.floor(now / 120) & 1;
}
export function candleFlameHitbox(h: Hazard) {
  // Flame is 5x4 at the top of the 5x7 body.
  return { x: h.x - 2, y: h.y - 11, w: 5, h: 4 };
}

// Electric outlet: { kind:'outlet', x, y, dir: -1|+1 } — mounted on a
// wall. 2s cycle: 1.5s idle, 0.5s spark. The spark hitbox extends
// 80px horizontally toward `dir` during the active window.
export const OUTLET_SPARK_LEN = 80;
export function tickOutlet(h: Hazard, now: number) {
  const t = (now % 2000) / 2000;
  h._active = t > 0.75;
  h._sparkFrame = Math.floor(now / 60) & 1;
}
export function outletSparkHitbox(h: Hazard) {
  if (!h._active) return null;
  const w = OUTLET_SPARK_LEN;
  const x = h.dir > 0 ? h.x + 8 : h.x - w;
  return { x, y: h.y + 3, w, h: 4 };
}

// Ceiling drip: { kind:'drip', x, y, _phase? } — emits a falling droplet
// every 3s. The droplet lives on the entity (one at a time): when it
// hits the floor we pop a brief splash + reset. _phase offsets the cycle
// per drip so rooms with multiple drips can stagger them.
export const DRIP_PERIOD_MS = 3000;
export const DROP_SPEED = 3; // px/frame fall — heavier than the plane

export function tickDrip(h: Hazard, now: number, floorY: number) {
  if (h._dropY == null) {
    const phase = (((now - (h._phase || 0)) % DRIP_PERIOD_MS) + DRIP_PERIOD_MS) % DRIP_PERIOD_MS;
    if (phase < 16) {
      h._dropY = h.y + 3;
      h._splashUntil = 0;
    }
  } else {
    h._dropY += DROP_SPEED;
    if (h._dropY > floorY - 2) {
      h._splashUntil = now + 220;
      h._dropY = null;
    }
  }
  h._splashFrame = Math.floor(now / 70) & 1;
  h._splashing = h._splashUntil > now;
}

export function dripHitbox(h: Hazard) {
  if (h._dropY == null) return null;
  return { x: h.x - 1, y: h._dropY, w: 3, h: 4 };
}

// Wind-up clock: { kind:'clock', x, y, minX, maxX, dir:-1|+1 }. Walks
// along the floor at 1 px/frame between x-limits, bouncing off them.
// The body is always lethal — most dangerous hazard since it moves into
// the player's path actively.
export function tickClock(h: Hazard /*, now*/) {
  h.x += h.dir;
  if (h.x <= h.minX) {
    h.x = h.minX;
    h.dir = +1;
  } else if (h.x >= h.maxX) {
    h.x = h.maxX;
    h.dir = -1;
  }
}
export function clockHitbox(h: Hazard) {
  return { x: h.x, y: h.y - 10, w: 12, h: 10 };
}

// ── Pickups ────────────────────────────────────────────────────────

// Pickup: { kind:'battery'|'balloon'|'rubberband', x, y, taken:false }.
// 8x8 hitbox. `taken` flips on collect and is reset on respawn so a run
// of the same room is repeatable per life.
export function pickupHitbox(p: Pickup) {
  return { x: p.x, y: p.y, w: 8, h: 8 };
}

// ── Vents ──────────────────────────────────────────────────────────

// Vent: { kind:'vent', x, y, w, strength?, side? } — usually y=floor with
// side='up' (or omitted). While the plane bbox overlaps the vent's column
// the step adds an upward (or sideways) acceleration; vent itself is
// harmless. Wall-mounted variants set side='left'/'right' to push the
// plane horizontally — useful for one-way passages.
export function ventHitbox(v: Vent) {
  if (v.side === "left" || v.side === "right") {
    return { x: v.x, y: v.y, w: 4, h: v.w }; // wall-mounted vent — w is column height
  }
  // Floor vent — column extends from the grille up through the room.
  return { x: v.x, y: 0, w: v.w, h: 1000 };
}

// ── AABB helper ────────────────────────────────────────────────────

export function rectsOverlap(a: { x: any; y: any; w: any; h: any; }, b: { x: any; y: any; w: number; h: any; } | { x: any; y: number; w: any; h: number; }) {
  if (!a || !b) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
