// Chopper's battlefield, drawn in its painter worker (sdk/gui/drawing-worker.ts).
// The driver (chopper-window.ts) runs the game, the AI and the network and
// posts each frame's snapshot (render.ts's chopperFrame), then asks for a
// Paint; this draws the sky, the hills, the ground and every unit with the
// Painter off the page's thread. Your side wears the theme's foreground, the
// enemy its accent, so a dark-mode or accent change repaints with no code here.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Gradient, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import {
  WORLD_W,
  GROUND_LINE,
  BASE_WIDTH,
  BASE_HP_MAX,
  BUNKER_HP_MAX,
  SUPER_BUNKER_HP_MAX,
  TURRET_HP_MAX,
} from "./game.ts";
import { UNITS } from "./units.ts";
import { HELICOPTER_RIGHT, HELICOPTER_LEFT, PARACHUTE, type Sprite } from "./sprites.ts";
import type { ChopperFrame } from "./render.ts";

// This worker is one battlefield's instance state: it starts with the canvas
// and ends with it, so its module scope is the instance (not app-wide state).
let frame: ChopperFrame | null = null;

const FG = Color.foreground;
const ACCENT = Color.accent;
const DAY_NIGHT_PERIOD_MS = 240_000;
const dayNightFactor = (tMs: number) =>
  0.5 - 0.5 * Math.cos(((tMs % DAY_NIGHT_PERIOD_MS) / DAY_NIGHT_PERIOD_MS) * Math.PI * 2);
const mine = (side: string, view: string) =>
  view === "enemy" ? side === "enemy" : side === "player";
const fill = (c: Color) => new Paint().color(c);

// Each sprite as one path of its lit pixels, built the first time it shows.
const spritePaths = new Map<Sprite, Path>();
function spritePath(s: Sprite): Path {
  let path = spritePaths.get(s);
  if (!path) {
    path = new Path();
    for (let py = 0; py < s.h; py++)
      for (let px = 0; px < s.w; px++) if (s.pixels[py * s.w + px]) path.addRect(px, py, 1, 1);
    spritePaths.set(s, path);
  }
  return path;
}

function draw(p: Painter, f: ChopperFrame): void {
  const { camera, viewSide, width, height } = f;
  const sx = width / camera.w;
  const sy = height / camera.h;
  const backdropSy = height / 360;
  const X = (x: number) => (x - camera.x) * sx;
  const Y = (y: number) => y * sy;
  const rect = (x: number, y: number, w: number, h: number, c: Color) =>
    p.drawRect(x, y, w, h, fill(c));
  const rectW = (x: number, y: number, w: number, h: number, c: Color) =>
    rect(X(x), Y(y), w * sx, h * sy, c);
  const oval = (cx: number, cy: number, rx: number, ry: number, paint: Paint) =>
    p.drawOval(cx - rx, cy - ry, rx * 2, ry * 2, paint);
  const line = (x0: number, y0: number, x1: number, y1: number, c: Color, w: number) =>
    p.drawLine(x0, y0, x1, y1, new Paint().stroke(w).color(c));
  const side = (s: string) => (mine(s, viewSide) ? FG : ACCENT);
  const hp = (x: number, y: number, w: number, frac: number) => {
    rect(x - w / 2, y, w, 3 * sy, FG.withOpacity(0.18));
    rect(x - w / 2, y, w * Math.max(0, Math.min(1, frac)), 3 * sy, frac > 0.4 ? FG : ACCENT);
  };
  const sprite = (s: Sprite, x: number, y: number, c: Color) => {
    p.save();
    p.translate(x, y);
    p.scale(sx, sy);
    p.drawPath(spritePath(s), fill(c));
    p.restore();
  };

  const night = f.difficulty === "tutorial" ? 0 : dayNightFactor(f.tMs);
  p.drawRect(
    0,
    0,
    width,
    height,
    new Paint().shader(
      Gradient.linear(0, 0, 0, height * 0.7, [
        ACCENT.withOpacity(0.08 * (1 - night) + 0.02),
        FG.withOpacity(0.04 + 0.1 * night),
      ]),
    ),
  );
  const ridge = new Path().moveTo(0, GROUND_LINE * backdropSy);
  for (let i = 0; i <= Math.ceil(width / 30); i++)
    ridge.lineTo(
      i * 30,
      (GROUND_LINE - 40 + Math.sin((i * 30 + camera.x * 0.4) * 0.012) * 18) * backdropSy,
    );
  p.drawPath(ridge.lineTo(width, height).lineTo(0, height).close(), fill(FG.withOpacity(0.12)));
  const cloudSpan = width + 200;
  for (let i = 0; i < 6; i++) {
    let x = ((i * 800 - ((camera.x * 0.6) % 800) + f.tMs * 0.005) % cloudSpan) - 100;
    if (x < -100) x += cloudSpan;
    oval(x, 30 + 12 * i, 60, 16, fill(FG.withOpacity(0.1)));
  }
  rectW(0, GROUND_LINE, WORLD_W, 360 - GROUND_LINE, FG.withOpacity(0.22));
  line(X(0), Y(GROUND_LINE), X(WORLD_W), Y(GROUND_LINE), FG.withOpacity(0.55), sy);

  for (const b of f.bunkers) {
    const w = b.super ? 80 : 40;
    const h = b.super ? 36 : 22;
    const y = GROUND_LINE - h;
    rectW(b.x - w / 2, y, w, h, b.owner === "neutral" ? FG.withOpacity(0.55) : side(b.owner));
    rectW(b.x - w / 2 + w * 0.2, y + h * 0.3, w * 0.6, 3, Color.rgb(0, 0, 0).withOpacity(0.5));
    const max = b.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
    if (b.hp < max) hp(X(b.x), Y(y - 6), (b.super ? 60 : 30) * sx, b.hp / max);
  }
  for (const b of f.bases) {
    const y = GROUND_LINE - 60;
    rectW(b.x - BASE_WIDTH / 2, y, BASE_WIDTH, 60, side(b.side));
    rectW(b.x - 30, y - 4, 60, 4, FG.withOpacity(0.55));
    line(X(b.x), Y(y - 4), X(b.x), Y(y - 30), FG.withOpacity(0.55), sy);
    if (b.hp < BASE_HP_MAX) hp(X(b.x), Y(y - 38), 80 * sx, b.hp / BASE_HP_MAX);
  }
  for (const q of f.turrets) {
    if (!q.alive) continue;
    const y = GROUND_LINE - 12;
    rectW(q.x - 6, y, 12, 12, ACCENT);
    const angle = q.target ? Math.atan2(q.target[1] - y, q.target[0] - q.x) : -Math.PI / 2;
    line(X(q.x), Y(y), X(q.x + 14 * Math.cos(angle)), Y(y + 14 * Math.sin(angle)), ACCENT, 2 * sy);
    if (q.hp < TURRET_HP_MAX) hp(X(q.x), Y(y - 6), 18 * sx, q.hp / TURRET_HP_MAX);
  }
  for (const u of f.units) {
    const d = UNITS[u.kind as keyof typeof UNITS];
    if (!d) continue;
    const y = GROUND_LINE - d.height;
    const c = side(u.side);
    if (u.kind === "infantry" || u.kind === "engineer") {
      rectW(u.x - 3, y, 6, d.height, c);
      if (u.kind === "engineer") {
        rectW(u.x - 1, y + 4, 2, 6, FG);
        rectW(u.x - 3, y + 6, 6, 2, FG);
      }
    } else if (u.kind === "missile-van") {
      rectW(u.x - 11, y + 2, 22, 10, c);
      rectW(u.x - 9, y, 12, 4, c);
    } else if (u.kind === "tank") {
      rectW(u.x - 12, y + 6, 24, 6, c);
      rectW(u.x - 8, y + 2, 16, 6, c);
      rectW(u.x - 2, y - 2, 4, 6, c);
      rectW(u.x + (u.side === "player" ? 2 : -10), y, 8, 2, c);
    } else if (u.kind === "missile-launcher") {
      rectW(u.x - 9, y + 8, 18, 4, c);
      rectW(u.x - 1, y, 2, 12, c);
      rectW(u.x - 6, y - 2, 12, 4, c);
    }
  }
  for (const h of f.helicopters) {
    if (!h.alive) continue;
    const s = h.facing >= 0 ? HELICOPTER_RIGHT : HELICOPTER_LEFT;
    sprite(s, X(h.x - s.w / 2), Y(h.y - s.h / 2), side(h.side));
    oval(
      X(h.x),
      Y(h.y - 9),
      (14 + 4 * Math.sin(f.tMs / 30)) * sx,
      1.5 * sy,
      fill(side(h.side).withOpacity(0.55)),
    );
    if (h.hp < 25) hp(X(h.x), Y(h.y - 18), 28 * sx, h.hp / 25);
  }
  for (const q of f.parachutes) sprite(PARACHUTE, X(q.x - 8), Y(q.y - 14), side(q.side));
  for (const b of f.bullets) rectW(b.x - 2, b.y - 1, 4, 2, side(b.side));
  for (const b of f.bombs) rectW(b.x - 2, b.y - 4, 4, 8, FG);
  for (const m of f.missiles) {
    const c = side(m.side);
    p.save();
    // Translate, scale, then turn — the order the scene always applied.
    p.translate(X(m.x), Y(m.y));
    p.scale(sx, sy);
    p.rotate((m.angle * 180) / Math.PI);
    rect(-5, -2, 10, 4, c);
    rect(-10, -1, 5, 2, c.withOpacity(0.4));
    p.restore();
  }
  for (const e of f.explosions) {
    const k = e.t / 280;
    const radius = e.r * (0.4 + 0.6 * k);
    oval(
      X(e.x),
      Y(e.y),
      radius * sx,
      radius * sy,
      new Paint().stroke(2).color(FG.withOpacity(1 - k)),
    );
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      rectW(
        e.x + Math.cos(a) * radius - 1,
        e.y + Math.sin(a) * radius - 1,
        2,
        2,
        ACCENT.withOpacity(1 - k),
      );
    }
  }
}

function isFrame(data: JsonValue): data is ChopperFrame {
  return typeof data === "object" && data !== null && "camera" in data && "helicopters" in data;
}

workerCanvas()
  .onMessage((data) => {
    if (isFrame(data)) frame = data;
  })
  .onPaint(({ painter: p }) => {
    p.clear();
    if (frame) draw(p, frame);
  });
