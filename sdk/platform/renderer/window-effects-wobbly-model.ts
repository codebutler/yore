import { requiredValue as checkedInvariant } from "../required-value.ts";
import { itemAt } from "../../std/array.ts";
// Wobbly windows — the spring lattice, with no DOM or GL in sight.
//
// Straight port of Compiz's `wobbly.c` model: a 4×4 grid of mass points
// ("objects") joined by springs to their horizontal and vertical neighbours.
// One point is *immobile* — pinned to where it should be if the window were
// rigid. Everything else is dragged along by the springs, which is the whole
// trick: move the window and the pinned point teleports while the rest of the
// lattice has to catch up, so the far edge trails, overshoots, and jiggles
// back. Resize is the same story with the rest offsets changing instead.
//
// The 4×4 grid is then used as the control net of a bicubic Bézier patch
// (Compiz's `bezierPatchEvaluate`), which the renderer samples on a finer
// mesh. A uniformly-spaced control net reproduces the rectangle exactly, so a
// settled window is pixel-identical to the undeformed one.
//
// Integration is Compiz's verbatim: a fixed 15 ms substep with the timestep
// folded into the constants (velocity += force / MASS), which is why the
// numbers below look unitless. Keep them — they ARE the Compiz feel.

export type Rect = { left: number; top: number; width: number; height: number };

/** Control points per side. 4×4 = a bicubic patch, exactly like Compiz. */
export const GRID = 4;

export const SPRING_K = 8.0;
export const FRICTION = 3.0;
const MASS = 15.0;

/** Compiz's fixed integration step. */
const STEP_MS = 15;
/** Cap substeps per frame so a stalled tab doesn't integrate a whole second. */
const MAX_STEPS = 8;

/** Settled = nothing is moving and nothing is out of place (screen px). */
const SETTLE_VELOCITY = 0.05;
const SETTLE_OFFSET = 0.15;

export type WobblePoint = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number;
  fy: number;
};

export type WobbleModel = {
  rect: Rect;
  /** Row-major GRID×GRID control points, in screen pixels. */
  points: WobblePoint[];
  /** Index of the pinned (immobile) point — the grab handle. */
  anchor: number;
  springK: number;
  friction: number;
};

/** Where control point (row, col) sits when the window is rigid. */
export function restPoint(rect: Rect, row: number, col: number) {
  return {
    x: rect.left + (col / (GRID - 1)) * rect.width,
    y: rect.top + (row / (GRID - 1)) * rect.height,
  };
}

/** The control point nearest a screen position — Compiz anchors the grab. */
export function anchorIndexFor(rect: Rect, x: number, y: number) {
  const col = Math.round(rect.width > 0 ? ((x - rect.left) / rect.width) * (GRID - 1) : 0);
  const row = Math.round(rect.height > 0 ? ((y - rect.top) / rect.height) * (GRID - 1) : 0);
  const c = Math.min(GRID - 1, Math.max(0, col));
  const r = Math.min(GRID - 1, Math.max(0, row));
  return r * GRID + c;
}

/** Compiz's `modelSetMiddleAnchor` — the settle-after-release anchor. */
export const MIDDLE_ANCHOR = Math.floor(GRID / 2) * GRID + Math.floor(GRID / 2);

export function createModel(rect: Rect, anchor = MIDDLE_ANCHOR): WobbleModel {
  const points: WobblePoint[] = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const p = restPoint(rect, r, c);
      points.push({ x: p.x, y: p.y, vx: 0, vy: 0, fx: 0, fy: 0 });
    }
  }
  return {
    rect: { ...rect },
    points,
    anchor,
    springK: SPRING_K,
    friction: FRICTION,
  };
}

export function setAnchor(model: WobbleModel, anchor: number) {
  model.anchor = Math.min(model.points.length - 1, Math.max(0, anchor));
}

/**
 * Move/resize the window the lattice is modelling. The pinned point jumps to
 * its new rest position (that's the rigid part of the motion); every other
 * point keeps its current position and momentum, so the springs have to pull
 * them into the new shape — the wobble.
 */
export function setRect(model: WobbleModel, rect: Rect) {
  model.rect = { ...rect };
  const a = itemAt(model.points, model.anchor);
  if (a) {
    const rest = restPoint(rect, Math.floor(model.anchor / GRID), model.anchor % GRID);
    a.x = rest.x;
    a.y = rest.y;
    a.vx = 0;
    a.vy = 0;
  }
}

/** Drop the lattice onto the rigid rect (no wobble) — teardown / reset. */
export function snapToRest(model: WobbleModel) {
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const p = itemAt(model.points, r * GRID + c);
      if (!p) continue;
      const rest = restPoint(model.rect, r, c);
      p.x = rest.x;
      p.y = rest.y;
      p.vx = 0;
      p.vy = 0;
      p.fx = 0;
      p.fy = 0;
    }
  }
}

function exertSpring(model: WobbleModel, ai: number, bi: number, offX: number, offY: number) {
  const a = itemAt(model.points, ai);
  const b = itemAt(model.points, bi);
  if (!a || !b) return;
  // Compiz's springExertForces: each end is pulled halfway toward closing the
  // gap between the actual separation and the rest offset.
  const dx = 0.5 * (b.x - a.x - offX);
  const dy = 0.5 * (b.y - a.y - offY);
  a.fx += model.springK * dx;
  a.fy += model.springK * dy;
  b.fx -= model.springK * dx;
  b.fy -= model.springK * dy;
}

function substep(model: WobbleModel) {
  const offX = model.rect.width / (GRID - 1);
  const offY = model.rect.height / (GRID - 1);
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const i = r * GRID + c;
      if (c < GRID - 1) exertSpring(model, i, i + 1, offX, 0);
      if (r < GRID - 1) exertSpring(model, i, i + GRID, 0, offY);
    }
  }
  for (let i = 0; i < model.points.length; i++) {
    const p = itemAt(model.points, i);
    if (!p) continue;
    if (i === model.anchor) {
      p.vx = 0;
      p.vy = 0;
      p.fx = 0;
      p.fy = 0;
      continue;
    }
    p.fx -= model.friction * p.vx;
    p.fy -= model.friction * p.vy;
    p.vx += p.fx / MASS;
    p.vy += p.fy / MASS;
    p.x += p.vx;
    p.y += p.vy;
    p.fx = 0;
    p.fy = 0;
  }
}

/**
 * Advance the lattice by `elapsedMs` of wall clock, in fixed substeps.
 * Returns the leftover milliseconds the caller should carry into the next
 * frame (Compiz integrates on its own clock, not the paint clock).
 */
export function stepModel(model: WobbleModel, elapsedMs: number) {
  let budget = Math.max(0, elapsedMs);
  let steps = 0;
  while (budget >= STEP_MS && steps < MAX_STEPS) {
    substep(model);
    budget -= STEP_MS;
    steps++;
  }
  // Ran out of substeps (background tab, long GC): drop the backlog rather
  // than integrating it next frame, or the window snaps across the screen.
  return steps < MAX_STEPS ? budget : 0;
}

export function isSettled(model: WobbleModel) {
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const p = itemAt(model.points, r * GRID + c);
      if (!p) continue;
      if (Math.abs(p.vx) > SETTLE_VELOCITY || Math.abs(p.vy) > SETTLE_VELOCITY) return false;
      const rest = restPoint(model.rect, r, c);
      if (Math.abs(p.x - rest.x) > SETTLE_OFFSET) return false;
      if (Math.abs(p.y - rest.y) > SETTLE_OFFSET) return false;
    }
  }
  return true;
}

/** Cubic Bernstein weights for t ∈ [0,1]. */
function bernstein(t: number) {
  const s = 1 - t;
  return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t];
}

/** Bicubic Bézier patch over the control net — Compiz's bezierPatchEvaluate. */
export function patchPoint(model: WobbleModel, u: number, v: number) {
  const bu = bernstein(u);
  const bv = bernstein(v);
  let x = 0;
  let y = 0;
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const p = itemAt(model.points, r * GRID + c);
      if (!p) continue;
      const w =
        checkedInvariant(bv[r], "vertical Bernstein coefficient") *
        checkedInvariant(bu[c], "horizontal Bernstein coefficient");
      x += p.x * w;
      y += p.y * w;
    }
  }
  return { x, y };
}

/**
 * Evaluate the patch on a (cols+1)×(rows+1) mesh into `out` as xy pairs
 * (row-major, matching the renderer's static UV/index buffers). Separated
 * from the renderer so the "does a settled model reproduce the rect" property
 * is testable without a GL context.
 */
export function evaluateMesh(model: WobbleModel, cols: number, rows: number, out: Float32Array) {
  return evaluateSubMesh(model, { u0: 0, u1: 1, v0: 0, v1: 1 }, cols, rows, out);
}

/** A sub-rectangle of the patch's parameter space (0..1 on each axis). */
export type PatchRange = { u0: number; u1: number; v0: number; v1: number };

/**
 * Where `rect` sits inside the lattice's rect, as a patch range. A docked
 * window cluster wobbles as ONE lattice spanning the group's bounding box;
 * each member samples its own slice of that patch, so the members bend
 * together like a single sheet instead of each jiggling on its own.
 */
export function rangeWithin(outer: Rect, rect: Rect): PatchRange {
  const w = outer.width > 0 ? outer.width : 1;
  const h = outer.height > 0 ? outer.height : 1;
  return {
    u0: (rect.left - outer.left) / w,
    u1: (rect.left + rect.width - outer.left) / w,
    v0: (rect.top - outer.top) / h,
    v1: (rect.top + rect.height - outer.top) / h,
  };
}

/**
 * `evaluateMesh` over a slice of the patch — the (cols+1)×(rows+1) mesh spans
 * `range` instead of the whole unit square. A settled lattice is affine in
 * (u, v), so a member's slice lands exactly on the member's own rect.
 */
export function evaluateSubMesh(
  model: WobbleModel,
  range: PatchRange,
  cols: number,
  rows: number,
  out: Float32Array,
) {
  const { u0, u1, v0, v1 } = range;
  const bu: number[][] = [];
  for (let c = 0; c <= cols; c++) bu.push(bernstein(u0 + ((u1 - u0) * c) / cols));
  let k = 0;
  for (let r = 0; r <= rows; r++) {
    const bv = bernstein(v0 + ((v1 - v0) * r) / rows);
    for (let c = 0; c <= cols; c++) {
      const wu = checkedInvariant(bu[c], "horizontal Bernstein coefficients");
      let x = 0;
      let y = 0;
      for (let gr = 0; gr < GRID; gr++) {
        const wv = checkedInvariant(bv[gr], "vertical Bernstein coefficient");
        if (wv === 0) continue;
        for (let gc = 0; gc < GRID; gc++) {
          const p = itemAt(model.points, gr * GRID + gc);
          if (!p) continue;
          const w = wv * checkedInvariant(wu[gc], "horizontal Bernstein coefficient");
          x += p.x * w;
          y += p.y * w;
        }
      }
      out[k++] = x;
      out[k++] = y;
    }
  }
  return out;
}
