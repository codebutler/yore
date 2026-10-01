// Chopper scene renderer. Every frame is a closed semantic scene value.
import { rgbColor, type CanvasPrimitive, type ThemeColor } from "../../sdk/gui/toolkit.ts";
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
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

type Bullet = { x: number; y: number; side: string };
type Bomb = { x: number; y: number };
type Missile = { x: number; y: number; angle: number; side: string };
type Explosion = { x: number; y: number; r: number; t: number };
type Heli = { x: number; y: number; facing: number; hp: number; side: string; alive: boolean };
type ParachuteUnit = { x: number; y: number; side: string };
type Bunker = { x: number; hp: number; side: string; owner: string; super?: boolean };
type Base = { x: number; hp: number; side: string };
type Turret = { x: number; hp: number; alive: boolean; _target?: { x: number; y: number } | null };
type Unit = { x: number; kind: string; side: string };
type State = {
  tMs: number;
  difficulty: string;
  bunkers: Bunker[];
  bases: Base[];
  turrets: Turret[];
  units: Unit[];
  helicopters: Heli[];
  parachutes: ParachuteUnit[];
  bullets: Bullet[];
  bombs: Bomb[];
  missiles: Missile[];
  explosions: Explosion[];
};

export interface ChopperTheme {
  fg: ThemeColor;
  accent: ThemeColor;
  fgFull: ThemeColor;
  fgDim: ThemeColor;
  fgSoft: ThemeColor;
  fgGround: ThemeColor;
  accentFull: ThemeColor;
  accentDim: ThemeColor;
  accentSoft: ThemeColor;
}

const rgb = (v: ThemeColor | string, opacity = 1): ThemeColor => {
  if (typeof v !== "string") {
    if ("opacity" in v) return { ...v, opacity: v.opacity * opacity };
    return v;
  }
  const m = v.match(/(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?/);
  return m
    ? colorPaint(rgbColor(+m[1], +m[2], +m[3], opacity * (m[4] ? Number(m[4]) : 1)))
    : colorPaint(rgbColor(230, 230, 230, opacity));
};

export function createTheme(fg: ThemeColor | string, accent: ThemeColor | string): ChopperTheme {
  return {
    fg: rgb(fg),
    accent: rgb(accent),
    fgFull: rgb(fg),
    fgDim: rgb(fg, 0.55),
    fgSoft: rgb(fg, 0.18),
    fgGround: rgb(fg, 0.22),
    accentFull: rgb(accent),
    accentDim: rgb(accent, 0.55),
    accentSoft: rgb(accent, 0.18),
  };
}

const DAY_NIGHT_PERIOD_MS = 240_000;
const dayNightFactor = (tMs: number) =>
  0.5 - 0.5 * Math.cos(((tMs % DAY_NIGHT_PERIOD_MS) / DAY_NIGHT_PERIOD_MS) * Math.PI * 2);
const mine = (side: string, view: string) =>
  view === "enemy" ? side === "enemy" : side === "player";

function rect(
  p: CanvasPrimitive[],
  x: number,
  y: number,
  w: number,
  h: number,
  fill: ThemeColor,
): void {
  p.push({ type: "rectangle", origin: [x, y], size: [w, h], fill });
}

function ellipse(
  p: CanvasPrimitive[],
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: ThemeColor,
): void {
  p.push({ type: "ellipse", center: [cx, cy], radius: [rx, ry], fill });
}

function sprite(
  p: CanvasPrimitive[],
  s: Sprite,
  x: number,
  y: number,
  c: ThemeColor,
  sx = 1,
  sy = 1,
): void {
  const children: CanvasPrimitive[] = [];
  for (let py = 0; py < s.h; py++)
    for (let px = 0; px < s.w; px++)
      if (s.pixels[py * s.w + px])
        children.push({ type: "rectangle", origin: [px, py], size: [1, 1], fill: c });
  p.push({ type: "group", children, transform: { translate: [x, y], scale: [sx, sy] } });
}

function hp(
  p: CanvasPrimitive[],
  x: number,
  y: number,
  w: number,
  f: number,
  t: ChopperTheme,
  sy = 1,
): void {
  rect(p, x - w / 2, y, w, 3 * sy, t.fgSoft);
  rect(p, x - w / 2, y, w * Math.max(0, Math.min(1, f)), 3 * sy, f > 0.4 ? t.fgFull : t.accentFull);
}

export function renderFrame(
  game: { state: State },
  camera: { x: number; w: number; h: number },
  theme: ChopperTheme,
  viewSide = "player",
  width = camera.w,
  height = camera.h,
): CanvasPrimitive[] {
  const p: CanvasPrimitive[] = [];
  const t = game.state;
  const sx = width / camera.w;
  const sy = height / camera.h;
  const backdropSy = height / 360;
  const X = (x: number) => (x - camera.x) * sx;
  const Y = (y: number) => y * sy;
  const rectW = (x: number, y: number, w: number, h: number, fill: ThemeColor) =>
    rect(p, X(x), Y(y), w * sx, h * sy, fill);
  const night = t.difficulty === "tutorial" ? 0 : dayNightFactor(t.tMs);
  p.push({
    type: "rectangle",
    origin: [0, 0],
    size: [width, height],
    fill: {
      type: "linear-gradient",
      from: [0, 0],
      to: [0, height * 0.7],
      stops: [
        { offset: 0, color: rgb(theme.accent, 0.08 * (1 - night) + 0.02) },
        { offset: 1, color: rgb(theme.fg, 0.04 + 0.1 * night) },
      ],
    },
  });
  const ridge: CanvasPrimitive = {
    type: "path",
    commands: [
      { type: "move", to: [0, GROUND_LINE * backdropSy] },
      ...Array.from({ length: Math.ceil(width / 30) + 1 }, (_, i) => ({
        type: "line" as const,
        to: [
          i * 30,
          (GROUND_LINE - 40 + Math.sin((i * 30 + camera.x * 0.4) * 0.012) * 18) * backdropSy,
        ] as const,
      })),
      { type: "line", to: [width, height] },
      { type: "line", to: [0, height] },
      { type: "close" },
    ],
    fill: rgb(theme.fg, 0.12),
  };
  p.push(ridge);
  const cloudSpan = width + 200;
  for (let i = 0; i < 6; i++) {
    let x = ((i * 800 - ((camera.x * 0.6) % 800) + t.tMs * 0.005) % cloudSpan) - 100;
    if (x < -100) x += cloudSpan;
    ellipse(p, x, 30 + 12 * i, 60, 16, rgb(theme.fg, 0.1));
  }
  rectW(0, GROUND_LINE, WORLD_W, 360 - GROUND_LINE, theme.fgGround);
  p.push({
    type: "line",
    from: [X(0), Y(GROUND_LINE)],
    to: [X(WORLD_W), Y(GROUND_LINE)],
    color: theme.fgDim,
    width: sy,
  });

  for (const b of t.bunkers) {
    const w = b.super ? 80 : 40;
    const h = b.super ? 36 : 22;
    const y = GROUND_LINE - h;
    const fill =
      b.owner === "neutral"
        ? theme.fgDim
        : mine(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull;
    rectW(b.x - w / 2, y, w, h, fill);
    rectW(b.x - w / 2 + w * 0.2, y + h * 0.3, w * 0.6, 3, rgb("0 0 0", 0.5));
    const max = b.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
    if (b.hp < max) hp(p, X(b.x), Y(y - 6), (b.super ? 60 : 30) * sx, b.hp / max, theme, sy);
  }
  for (const b of t.bases) {
    const y = GROUND_LINE - 60;
    rectW(
      b.x - BASE_WIDTH / 2,
      y,
      BASE_WIDTH,
      60,
      mine(b.side, viewSide) ? theme.fgFull : theme.accentFull,
    );
    rectW(b.x - 30, y - 4, 60, 4, theme.fgDim);
    p.push({
      type: "line",
      from: [X(b.x), Y(y - 4)],
      to: [X(b.x), Y(y - 30)],
      color: theme.fgDim,
      width: sy,
    });
    if (b.hp < BASE_HP_MAX) hp(p, X(b.x), Y(y - 38), 80 * sx, b.hp / BASE_HP_MAX, theme, sy);
  }
  for (const q of t.turrets) {
    if (!q.alive) continue;
    const y = GROUND_LINE - 12;
    rectW(q.x - 6, y, 12, 12, theme.accentFull);
    const angle = q._target ? Math.atan2(q._target.y - y, q._target.x - q.x) : -Math.PI / 2;
    p.push({
      type: "line",
      from: [X(q.x), Y(y)],
      to: [X(q.x + 14 * Math.cos(angle)), Y(y + 14 * Math.sin(angle))],
      color: theme.accentFull,
      width: 2 * sy,
    });
    if (q.hp < TURRET_HP_MAX) hp(p, X(q.x), Y(y - 6), 18 * sx, q.hp / TURRET_HP_MAX, theme, sy);
  }
  for (const u of t.units) {
    const d = UNITS[u.kind as keyof typeof UNITS];
    if (!d) continue;
    const y = GROUND_LINE - d.height;
    const c = mine(u.side, viewSide) ? theme.fgFull : theme.accentFull;
    if (u.kind === "infantry" || u.kind === "engineer") {
      rectW(u.x - 3, y, 6, d.height, c);
      if (u.kind === "engineer") {
        rectW(u.x - 1, y + 4, 2, 6, theme.fgFull);
        rectW(u.x - 3, y + 6, 6, 2, theme.fgFull);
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
  for (const h of t.helicopters) {
    if (!h.alive) continue;
    const s = h.facing >= 0 ? HELICOPTER_RIGHT : HELICOPTER_LEFT;
    const c = mine(h.side, viewSide) ? theme.fgFull : theme.accentFull;
    sprite(p, s, X(h.x - s.w / 2), Y(h.y - s.h / 2), c, sx, sy);
    ellipse(
      p,
      X(h.x),
      Y(h.y - 9),
      (14 + 4 * Math.sin(t.tMs / 30)) * sx,
      1.5 * sy,
      rgb(mine(h.side, viewSide) ? theme.fg : theme.accent, 0.55),
    );
    if (h.hp < 25) hp(p, X(h.x), Y(h.y - 18), 28 * sx, h.hp / 25, theme, sy);
  }
  for (const q of t.parachutes)
    sprite(
      p,
      PARACHUTE,
      X(q.x - 8),
      Y(q.y - 14),
      mine(q.side, viewSide) ? theme.fgFull : theme.accentFull,
      sx,
      sy,
    );
  for (const b of t.bullets)
    rectW(b.x - 2, b.y - 1, 4, 2, mine(b.side, viewSide) ? theme.fgFull : theme.accentFull);
  for (const b of t.bombs) rectW(b.x - 2, b.y - 4, 4, 8, theme.fgFull);
  for (const m of t.missiles) {
    const c = mine(m.side, viewSide) ? theme.fgFull : theme.accentFull;
    p.push({
      type: "group",
      children: [
        { type: "rectangle", origin: [-5, -2], size: [10, 4], fill: c },
        {
          type: "rectangle",
          origin: [-10, -1],
          size: [5, 2],
          fill: rgb(mine(m.side, viewSide) ? theme.fg : theme.accent, 0.4),
        },
      ],
      transform: { translate: [X(m.x), Y(m.y)], scale: [sx, sy], rotate: m.angle },
    });
  }
  for (const e of t.explosions) {
    const f = e.t / 280;
    const radius = e.r * (0.4 + 0.6 * f);
    p.push({
      type: "ellipse",
      center: [X(e.x), Y(e.y)],
      radius: [radius * sx, radius * sy],
      stroke: rgb(theme.fg, 1 - f),
      strokeWidth: 2,
    });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      rectW(
        e.x + Math.cos(a) * radius - 1,
        e.y + Math.sin(a) * radius - 1,
        2,
        2,
        rgb(theme.accent, 1 - f),
      );
    }
  }
  return p;
}

export function renderRadar(
  game: { state: Pick<State, "bunkers" | "bases" | "units" | "helicopters"> },
  camera: { x: number; w: number },
  theme: ChopperTheme,
  viewSide = "player",
  width = 320,
  height = 40,
): CanvasPrimitive[] {
  const p: CanvasPrimitive[] = [];
  rect(p, 0, height - 4, width, 4, theme.fgSoft);
  for (const b of game.state.bunkers) {
    const x = (b.x / WORLD_W) * width;
    const w = b.super ? 4 : 2;
    rect(
      p,
      x - w / 2,
      height - 12,
      w,
      8,
      b.owner === "neutral"
        ? theme.fgDim
        : mine(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull,
    );
  }
  for (const b of game.state.bases) {
    const x = (b.x / WORLD_W) * width;
    rect(p, x - 4, height - 14, 8, 12, mine(b.side, viewSide) ? theme.fgFull : theme.accentFull);
  }
  for (const u of game.state.units) {
    const x = (u.x / WORLD_W) * width;
    rect(p, x - 1, height - 8, 2, 2, mine(u.side, viewSide) ? theme.fgFull : theme.accentFull);
  }
  for (const h of game.state.helicopters) {
    if (!h.alive) continue;
    const x = (h.x / WORLD_W) * width;
    rect(p, x - 2, 2, 4, 4, mine(h.side, viewSide) ? theme.fgFull : theme.accentFull);
  }
  p.push({
    type: "path",
    commands: [
      { type: "move", to: [(camera.x / WORLD_W) * width, 1] },
      { type: "line", to: [((camera.x + camera.w) / WORLD_W) * width, 1] },
      { type: "line", to: [((camera.x + camera.w) / WORLD_W) * width, height - 2] },
      { type: "line", to: [(camera.x / WORLD_W) * width, height - 2] },
      { type: "close" },
    ],
    stroke: theme.fgDim,
  });
  return p;
}
