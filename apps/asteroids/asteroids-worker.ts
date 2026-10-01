// Asteroids' picture, drawn in its painter worker from the frame game.ts posts.

import { Path } from "../../sdk/gui/drawing.ts";
import { drawToyFrames, fillRgb, strokeRgb, toyText } from "../../sdk/lib/toy-shell/draw.ts";
import type { AsteroidsFrame } from "./asteroids-frame.ts";

const SHIP_RADIUS = 9;

// Canvas 2D's miter limit, which the old scene stroked with (the Painter's
// default is 4).
const MITER = 10;
const outline = (r: number, g: number, b: number, width: number) =>
  strokeRgb(r, g, b, 1, width).miter(MITER);

const FG = outline(226, 232, 240, 1.5); // #e2e8f0
const ACCENT = outline(167, 243, 208, 1); // #a7f3d0
const UFO = outline(252, 165, 165, 1.5); // #fca5a5
const UFO_LINE = strokeRgb(252, 165, 165, 1, 1.5);
const BULLET = fillRgb(226, 232, 240);
const UFO_BULLET = fillRgb(251, 191, 36); // #fbbf24
const TEXT = fillRgb(226, 232, 240);
const DIM = fillRgb(226, 232, 240, 0.55);

/** A closed outline through points given as x, y pairs. */
function polygon(points: readonly number[]): Path {
  const path = new Path().moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) path.lineTo(points[i]!, points[i + 1]!);
  return path.close();
}

drawToyFrames<AsteroidsFrame>((p, f) => {
  const { width: W, height: H } = f;

  // Run `draw(x, y)` once at (cx, cy) plus its wrap-twins so entities
  // straddling an edge render whole on the opposite side.
  const wrapped = (cx: number, cy: number, r: number, draw: (x: number, y: number) => void) => {
    draw(cx, cy);
    if (cx - r < 0) draw(cx + W, cy);
    if (cx + r > W) draw(cx - W, cy);
    if (cy - r < 0) draw(cx, cy + H);
    if (cy + r > H) draw(cx, cy - H);
    if (cx - r < 0 && cy - r < 0) draw(cx + W, cy + H);
    if (cx + r > W && cy - r < 0) draw(cx - W, cy + H);
    if (cx - r < 0 && cy + r > H) draw(cx + W, cy - H);
    if (cx + r > W && cy + r > H) draw(cx - W, cy - H);
  };

  p.drawRect(0, 0, W, H, f.dark ? fillRgb(2, 6, 23) : fillRgb(11, 18, 32));

  // Starfield.
  const s = f.stars;
  for (let i = 0; i < s.length; i += 4)
    p.drawRect(s[i]!, s[i + 1]!, s[i + 2]!, s[i + 2]!, fillRgb(226, 232, 240, s[i + 3]!));

  // Asteroids.
  for (const rock of f.rocks) {
    const [cx, cy, r] = rock as [number, number, number];
    wrapped(cx, cy, r, (x, y) => {
      const pts: number[] = [];
      for (let i = 3; i < rock.length; i += 2) pts.push(x + rock[i]!, y + rock[i + 1]!);
      p.drawPath(polygon(pts), FG);
    });
  }

  const b = f.bullets;
  for (let i = 0; i < b.length; i += 2) p.drawCircle(b[i]!, b[i + 1]!, 1.8, BULLET);
  const ub = f.ufoBullets;
  for (let i = 0; i < ub.length; i += 2) p.drawCircle(ub[i]!, ub[i + 1]!, 2.2, UFO_BULLET);

  if (f.ufo) {
    const [ux, uy, r] = f.ufo as [number, number, number];
    wrapped(ux, uy, r * 1.4, (cx, cy) => {
      p.drawPath(
        polygon([cx - r, cy, cx - r * 0.5, cy + r * 0.45, cx + r * 0.5, cy + r * 0.45, cx + r, cy]),
        UFO,
      );
      p.drawLine(cx - r, cy, cx + r, cy, UFO_LINE);
      p.drawPath(
        polygon([
          cx - r * 0.55,
          cy,
          cx - r * 0.3,
          cy - r * 0.45,
          cx + r * 0.3,
          cy - r * 0.45,
          cx + r * 0.55,
          cy,
        ]),
        UFO,
      );
    });
  }

  if (f.ship) {
    const [sx, sy, angle] = f.ship as [number, number, number];
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    const r = SHIP_RADIUS;
    wrapped(sx, sy, r * 1.6, (cx, cy) => {
      const at = (x: number, y: number) => [cx + x * cos - y * sin, cy + x * sin + y * cos];
      p.drawPath(
        polygon([
          ...at(r, 0),
          ...at(-r * 0.8, r * 0.7),
          ...at(-r * 0.5, 0),
          ...at(-r * 0.8, -r * 0.7),
        ]),
        FG,
      );
      if (f.flame >= 0) {
        const [x0, y0] = at(-r * 0.5, r * 0.35) as [number, number];
        const [x1, y1] = at(-r * 1.2 - f.flame, 0) as [number, number];
        const [x2, y2] = at(-r * 0.5, -r * 0.35) as [number, number];
        p.drawPath(new Path().moveTo(x0, y0).lineTo(x1, y1).lineTo(x2, y2), ACCENT);
      }
    });
  }

  // Particles — short streaks in the direction of motion.
  const pt = f.particles;
  for (let i = 0; i < pt.length; i += 5)
    p.drawLine(pt[i]!, pt[i + 1]!, pt[i + 2]!, pt[i + 3]!, strokeRgb(226, 232, 240, pt[i + 4]!));

  // The score and level only on the desktop: a window shows them in its
  // statusbar.
  if (!f.windowed) {
    toyText(p, String(f.score).padStart(5, "0"), 14, 10, TEXT, { size: 26, baseline: "top" });
    toyText(p, "LEVEL " + f.level, W - 14, 14, DIM, {
      size: 16,
      align: "right",
      baseline: "top",
    });
    toyText(
      p,
      "← →  rotate    ↑/W  thrust    SPACE  fire    SHIFT  hyperspace    P  pause",
      12,
      H - 18,
      DIM,
      { size: 12 },
    );
  }

  if (f.phase === "paused" || f.phase === "gameover") {
    p.drawRect(0, 0, W, H, fillRgb(2, 6, 23, 0.65));
    const line = (text: string, dy: number, size: number) =>
      toyText(p, text, W / 2, H / 2 + dy, TEXT, { size, align: "center", baseline: "middle" });
    if (f.phase === "paused") {
      line("PAUSED", -8, 42);
      line("Press P to resume", 22, 18);
    } else {
      line("GAME OVER", -12, 42);
      line("Score: " + f.score, 16, 22);
      line("Press R to restart", 42, 16);
    }
  }
});
