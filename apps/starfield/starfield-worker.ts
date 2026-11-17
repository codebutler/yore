// Starfield's picture, drawn in its painter worker on the desktop layer:
// stars stream outward from the middle of the screen. Each carries an angle
// and a depth in (0, 1]; Update steps the depth toward 0 and Paint projects
// it with the inverse-depth trick, snapped to the 10 px blueprint grid so it
// reads as the desktop's own pixel art.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";

const STAR_COUNT = 220;
const SPEED = 0.45; // depth units / sec (smaller = slower warp)
const CELL = 10;
const STAR = Color.hex("#b4dcff");

interface Star {
  angle: number;
  depth: number;
  // Each star's own speed, so stars sweep separate trajectories instead of
  // all sharing one radius.
  speed: number;
}

function spawnStar(initial = false): Star {
  return {
    angle: Math.random() * Math.PI * 2,
    depth: initial ? Math.random() : 1.0,
    speed: 1 + Math.random() * 0.6,
  };
}

// This worker is one run of the saver: its module scope is the instance.
const stars: Star[] = Array.from({ length: STAR_COUNT }, () => spawnStar(true));
let width = 0;
let height = 0;

workerCanvas()
  .onUpdate(({ elapsed }) => {
    const maxR = Math.hypot(width, height) / 2;
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      if (s === undefined) continue;
      s.depth -= SPEED * s.speed * elapsed;
      if (s.depth <= 0.02) {
        stars[i] = spawnStar(false);
        continue;
      }
      const r = (1 - s.depth) * maxR;
      const x = width / 2 + Math.cos(s.angle) * r;
      const y = height / 2 + Math.sin(s.angle) * r;
      if (width && (x < 0 || x > width || y < 0 || y > height)) stars[i] = spawnStar(false);
    }
  })
  .onPaint(({ painter: p }) => {
    width = p.width;
    height = p.height;
    p.clear();
    const maxR = Math.hypot(width, height) / 2;
    for (const s of stars) {
      const r = (1 - s.depth) * maxR;
      const x = width / 2 + Math.cos(s.angle) * r;
      const y = height / 2 + Math.sin(s.angle) * r;
      // Nearer (small depth) stars are a little bigger, so the warp reads 3D.
      const size = s.depth < 0.2 ? CELL : s.depth < 0.5 ? Math.max(2, CELL - 4) : 2;
      const alpha = 0.4 + (1 - s.depth) * 0.6;
      p.drawRect(
        Math.round(x / CELL) * CELL,
        Math.round(y / CELL) * CELL,
        size,
        size,
        new Paint().color(STAR).alpha(alpha),
      );
    }
  });
