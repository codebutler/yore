// Saver-only visual. Classic warp starfield — stars stream outward from
// the centre of the viewport. Stars carry an angle and a depth ∈ (0, 1];
// each frame we step depth toward 0 and project to (x, y) via the inverse-
// depth perspective trick. Position is snapped to the 10 px blueprint
// grid so the rendering reads as the same pixel-art idiom as the rest of
// the desktop.
//
// DOM-free: ctx passed as unknown, cast to OffscreenCanvasRenderingContext2D
// (webworker-lib type legal under no-DOM gate).

import { registerLayer } from "../../canvas-grid.ts";

const STAR_COUNT = 220;
const SPEED = 0.45; // depth units / sec (smaller = slower warp)
const COLOR = [180, 220, 255];

interface Star {
  angle: number;
  depth: number;
  // Per-star random speed so different stars sweep out separate
  // trajectories instead of all sharing a single radius.
  speed: number;
}

interface DrawArgs {
  ctx: unknown;
  dt: number;
  W: number;
  H: number;
  CELL: number;
}

function spawnStar(initial = false): Star {
  return {
    angle: Math.random() * Math.PI * 2,
    depth: initial ? Math.random() : 1.0,
    // Per-star random speed so different stars sweep out separate
    // trajectories instead of all sharing a single radius.
    speed: 1 + Math.random() * 0.6,
  };
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let stars: Star[] | null = null;

  function start() {
    if (active) return;
    active = true;
    stars = Array.from({ length: STAR_COUNT }, () => spawnStar(true));
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    stars = null;
  }

  function isActive() {
    return active;
  }

  function draw({ ctx: ctxUntyped, dt, W, H, CELL }: DrawArgs) {
    if (!stars) return;
    // Cast ctx to webworker-lib type (legal under no-DOM gate)
    const ctx = ctxUntyped as OffscreenCanvasRenderingContext2D;
    const cx = W / 2;
    const cy = H / 2;
    const maxR = Math.hypot(W, H) / 2;

    ctx.fillStyle = `rgb(${COLOR[0]},${COLOR[1]},${COLOR[2]})`;

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      s.depth -= SPEED * s.speed * dt;
      if (s.depth <= 0.02) {
        stars[i] = spawnStar(false);
        continue;
      }

      const r = (1 - s.depth) * maxR;
      const x = cx + Math.cos(s.angle) * r;
      const y = cy + Math.sin(s.angle) * r;

      if (x < 0 || x > W || y < 0 || y > H) {
        stars[i] = spawnStar(false);
        continue;
      }

      // Pixel-art snap. Closer (small depth) stars render slightly bigger
      // so the warp reads as 3D.
      const size = s.depth < 0.2 ? CELL : s.depth < 0.5 ? Math.max(2, CELL - 4) : 2;
      const sx = Math.round(x / CELL) * CELL;
      const sy = Math.round(y / CELL) * CELL;
      const alpha = 0.4 + (1 - s.depth) * 0.6;
      ctx.globalAlpha = alpha;
      ctx.fillRect(sx, sy, size, size);
    }
    ctx.globalAlpha = 1;
  }

  return { start, stop, isActive };
}
