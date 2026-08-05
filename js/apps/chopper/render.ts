// Chopper rendering. One frame == one call to renderFrame(ctx, game,
// camera, theme). Camera is { x, y, w, h } in world coords; we
// translate the ctx so all draws can use world coordinates directly.
// Theme is the result of createTheme(fg, accent) (see below) — the driver
// (chopper-window.ts) is the one calling getComputedStyle, cached at frame
// granularity so we don't hit it 100 times.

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
import { HELICOPTER_RIGHT, HELICOPTER_LEFT, PARACHUTE, drawSprite, drawRotor } from "./sprites.ts";

// Structural interface for a 2D canvas context (both HTML and Offscreen).
// This avoids holding DOM type references in nodom code.
interface CanvasGradient {
  addColorStop(offset: number, color: string): void;
}
interface CanvasPattern {
  // Marker interface for canvas pattern (we don't use it, but both
  // CanvasRenderingContext2D and OffscreenCanvasRenderingContext2D include it)
}
interface CanvasCtx {
  canvas: { width: number; height: number };
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    r: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  fill(): void;
  stroke(): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
}

// Day/night cycle period. 4 minutes is long enough that a single match
// usually sees one full transition; the player notices the color drift
// without it being distracting. Tutorial difficulty pins night to 0.
const DAY_NIGHT_PERIOD_MS = 240_000;

// Phase 0 = noon, 0.5 = midnight, 1 = noon again. Returns a 0..1 night
// factor: 0 = full sun, 1 = deep night. Cosine gives a smooth ease.
function dayNightFactor(tMs: number) {
  const phase = (tMs % DAY_NIGHT_PERIOD_MS) / DAY_NIGHT_PERIOD_MS;
  return 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
}

// Structural slices of the chopper game model (js/apps/chopper/game.js —
// untyped .js) that the renderer reads. Fields beyond these stay invisible.
type Bullet = { x: number; y: number; side: string };
type Bomb = { x: number; y: number };
type Missile = { x: number; y: number; angle: number; side: string };
type Explosion = { x: number; y: number; r: number; t: number };
type Heli = { x: number; y: number; facing: number; hp: number; side: string; alive: boolean };
type Parachute = { x: number; y: number; side: string };
type Bunker = { x: number; hp: number; side: string; owner: string; super?: boolean };
type Base = { x: number; hp: number; side: string };
type Turret = { x: number; hp: number; alive: boolean; _target?: { x: number; y: number } | null };
type Unit = { x: number; kind: string; side: string };
type ChopperState = {
  tMs: number;
  difficulty: string;
  bunkers: Bunker[];
  bases: Base[];
  turrets: Turret[];
  units: Unit[];
  helicopters: Heli[];
  parachutes: Parachute[];
  bullets: Bullet[];
  bombs: Bomb[];
  missiles: Missile[];
  explosions: Explosion[];
};

// The theme object every draw helper receives — derived from CSS custom
// properties. The driver (chopper-window.ts) reads getComputedStyle and
// calls createTheme() to derive the color strings.
export interface ChopperTheme {
  fg: string;
  accent: string;
  fgFull: string;
  fgDim: string;
  fgSoft: string;
  fgGround: string;
  accentFull: string;
  accentDim: string;
  accentSoft: string;
}

export function createTheme(fg: string, accent: string): ChopperTheme {
  return {
    fg,
    accent,
    fgFull: `rgb(${fg})`,
    fgDim: `rgb(${fg} / 0.55)`,
    fgSoft: `rgb(${fg} / 0.18)`,
    fgGround: `rgb(${fg} / 0.22)`,
    accentFull: `rgb(${accent})`,
    accentDim: `rgb(${accent} / 0.55)`,
    accentSoft: `rgb(${accent} / 0.18)`,
  };
}

// `viewSide` is the side this peer identifies as. In single-player the
// player is always 'player'. In a Net Battle the joiner's helicopter is
// the host's 'enemy' — passing viewSide='enemy' flips the color mapping
// so the joiner sees themselves as --c-fg on the left of the radar.
export function renderFrame(
  ctx: CanvasCtx,
  game: { state: ChopperState },
  camera: { x: number; w: number; h: number },
  theme: ChopperTheme,
  viewSide = "player",
) {
  const { canvas } = ctx;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Backdrop layers in SCREEN space (identity transform), so the
  // gradient fills the visible canvas and parallax can multiply
  // camera.x by an arbitrary factor without the world transform
  // re-applying it. These run before the world transform below.
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawSky(ctx, theme, game.state.tMs, game.state.difficulty);
  drawRidges(ctx, camera.x * 0.4, theme);
  drawClouds(ctx, camera.x * 0.6, theme, game.state.tMs);
  ctx.restore();

  // World→screen transform: world coords are (cameraX..cameraX+camera.w).
  // We scale to fit the canvas width.
  const sx = canvas.width / camera.w;
  const sy = canvas.height / camera.h;
  ctx.save();
  ctx.scale(sx, sy);
  ctx.translate(-camera.x, 0);

  drawGround(ctx, theme);
  drawBunkers(ctx, game.state.bunkers, theme, viewSide);
  drawBases(ctx, game.state.bases, theme, viewSide);
  drawTurrets(ctx, game.state.turrets, theme);
  drawUnits(ctx, game.state.units, theme, viewSide);
  drawHelicopters(ctx, game.state.helicopters, theme, game.state.tMs, viewSide);
  drawParachutes(ctx, game.state.parachutes, theme, viewSide);
  drawBullets(ctx, game.state.bullets, theme, viewSide);
  drawBombs(ctx, game.state.bombs, theme);
  drawMissiles(ctx, game.state.missiles, theme, viewSide);
  drawExplosions(ctx, game.state.explosions, theme);

  ctx.restore();
}

// Should this unit render in the local peer's "own" color? When viewSide
// is 'enemy' (a joiner peering at host-owned state), the 'enemy' side IS
// the local peer; otherwise 'player' is local. The result drives every
// fg-vs-accent color decision in this module.
function isMyColor(unitSide: string, viewSide: string) {
  if (viewSide === "enemy") return unitSide === "enemy";
  return unitSide === "player";
}

function drawBullets(ctx: CanvasCtx, bullets: Bullet[], theme: ChopperTheme, viewSide: string) {
  for (const b of bullets) {
    ctx.fillStyle = isMyColor(b.side, viewSide) ? theme.fgFull : theme.accentFull;
    ctx.fillRect(b.x - 2, b.y - 1, 4, 2);
  }
}

function drawBombs(ctx: CanvasCtx, bombs: Bomb[], theme: ChopperTheme) {
  for (const b of bombs) {
    ctx.fillStyle = theme.fgFull;
    ctx.fillRect(b.x - 2, b.y - 4, 4, 8);
  }
}

function drawMissiles(ctx: CanvasCtx, missiles: Missile[], theme: ChopperTheme, viewSide: string) {
  for (const m of missiles) {
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(m.angle);
    const mine = isMyColor(m.side, viewSide);
    ctx.fillStyle = mine ? theme.fgFull : theme.accentFull;
    ctx.fillRect(-5, -2, 10, 4);
    // Tail
    ctx.fillStyle = `rgb(${mine ? theme.fg : theme.accent} / 0.4)`;
    ctx.fillRect(-10, -1, 5, 2);
    ctx.restore();
  }
}

function drawExplosions(ctx: CanvasCtx, explosions: Explosion[], theme: ChopperTheme) {
  for (const e of explosions) {
    const t = e.t / 280;
    const r = e.r * (0.4 + 0.6 * t);
    ctx.strokeStyle = `rgb(${theme.fg} / ${1 - t})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
    ctx.stroke();
    // 6 outward-flung particles
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const px = e.x + Math.cos(a) * r;
      const py = e.y + Math.sin(a) * r;
      ctx.fillStyle = `rgb(${theme.accent} / ${1 - t})`;
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
  }
}

function drawHelicopters(
  ctx: CanvasCtx,
  helis: Heli[],
  theme: ChopperTheme,
  tMs: number,
  viewSide: string,
) {
  for (const h of helis) {
    if (!h.alive) continue;
    const sprite = h.facing >= 0 ? HELICOPTER_RIGHT : HELICOPTER_LEFT;
    const mine = isMyColor(h.side, viewSide);
    const color = mine ? theme.fgFull : theme.accentFull;
    drawSprite(ctx, sprite, h.x - sprite.w / 2, h.y - sprite.h / 2, color);
    // Rotor disc oscillates 10 → 18 px wide for a propeller blur.
    const wobble = 14 + 4 * Math.sin(tMs / 30);
    drawRotor(ctx, h.x, h.y - 9, wobble, 1.5, `rgb(${mine ? theme.fg : theme.accent} / 0.55)`);
    // HP bar — only shown when damaged.
    if (h.hp < 25) drawHpBar(ctx, h.x, h.y - 18, 28, h.hp / 25, theme);
  }
}

// Parachuting pilots — tinted by side, anchored so (p.x, p.y) is the
// canopy's top-center / pilot's foot point.
function drawParachutes(
  ctx: CanvasCtx,
  parachutes: Parachute[],
  theme: ChopperTheme,
  viewSide: string,
) {
  for (const p of parachutes || []) {
    const color = isMyColor(p.side, viewSide) ? theme.fgFull : theme.accentFull;
    drawSprite(ctx, PARACHUTE, p.x - 8, p.y - 14, color);
  }
}

// Small fixed-width HP bar for any entity. Color flips from theme.fg
// (healthy) to theme.accent (warning) below 40%.
function drawHpBar(
  ctx: CanvasCtx,
  cx: number,
  topY: number,
  w: number,
  frac: number,
  theme: ChopperTheme,
) {
  ctx.fillStyle = theme.fgSoft;
  ctx.fillRect(cx - w / 2, topY, w, 3);
  ctx.fillStyle = frac > 0.4 ? theme.fgFull : theme.accentFull;
  ctx.fillRect(cx - w / 2, topY, w * frac, 3);
}

function drawGround(ctx: CanvasCtx, theme: ChopperTheme) {
  ctx.fillStyle = theme.fgGround;
  ctx.fillRect(0, GROUND_LINE, WORLD_W, 360 - GROUND_LINE);
  // Ground line
  ctx.strokeStyle = theme.fgDim;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, GROUND_LINE);
  ctx.lineTo(WORLD_W, GROUND_LINE);
  ctx.stroke();
}

function drawBunkers(ctx: CanvasCtx, bunkers: Bunker[], theme: ChopperTheme, viewSide: string) {
  for (const b of bunkers) {
    const w = b.super ? 80 : 40;
    const h = b.super ? 36 : 22;
    const x = b.x - w / 2;
    const y = GROUND_LINE - h;
    ctx.fillStyle =
      b.owner === "neutral"
        ? theme.fgDim
        : isMyColor(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull;
    ctx.fillRect(x, y, w, h);
    // Slit window
    ctx.fillStyle = `rgb(0 0 0 / 0.5)`;
    ctx.fillRect(x + w * 0.2, y + h * 0.3, w * 0.6, 3);
    // HP bar — shown when damaged.
    const maxHp = b.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
    if (b.hp < maxHp) drawHpBar(ctx, b.x, y - 6, b.super ? 60 : 30, b.hp / maxHp, theme);
  }
}

function drawBases(ctx: CanvasCtx, bases: Base[], theme: ChopperTheme, viewSide: string) {
  for (const base of bases) {
    const x = base.x - BASE_WIDTH / 2;
    const y = GROUND_LINE - 60;
    ctx.fillStyle = isMyColor(base.side, viewSide) ? theme.fgFull : theme.accentFull;
    ctx.fillRect(x, y, BASE_WIDTH, 60);
    // Landing pad (top, flat 60-px segment in the center)
    ctx.fillStyle = theme.fgDim;
    ctx.fillRect(base.x - 30, y - 4, 60, 4);
    // Antenna
    ctx.strokeStyle = theme.fgDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(base.x, y - 4);
    ctx.lineTo(base.x, y - 30);
    ctx.stroke();
    // HP bar — shown when damaged.
    if (base.hp < BASE_HP_MAX) drawHpBar(ctx, base.x, y - 38, 80, base.hp / BASE_HP_MAX, theme);
  }
}

function drawTurrets(ctx: CanvasCtx, turrets: Turret[], theme: ChopperTheme) {
  for (const t of turrets) {
    if (!t.alive) continue;
    const baseY = GROUND_LINE - 12;
    ctx.fillStyle = theme.accentFull;
    ctx.fillRect(t.x - 6, baseY, 12, 12);
    // Aim barrel at _target if any, else straight up.
    let angle = -Math.PI / 2;
    if (t._target) {
      const dx = t._target.x - t.x;
      const dy = t._target.y - baseY;
      angle = Math.atan2(dy, dx);
    }
    ctx.save();
    ctx.translate(t.x, baseY);
    ctx.rotate(angle);
    ctx.fillRect(0, -1, 14, 2);
    ctx.restore();
    // HP bar when damaged.
    if (t.hp < TURRET_HP_MAX) drawHpBar(ctx, t.x, baseY - 6, 18, t.hp / TURRET_HP_MAX, theme);
  }
}

function drawUnits(ctx: CanvasCtx, units: Unit[], theme: ChopperTheme, viewSide: string) {
  for (const u of units) {
    const def = UNITS[u.kind as keyof typeof UNITS];
    const color = isMyColor(u.side, viewSide) ? theme.fgFull : theme.accentFull;
    const y = GROUND_LINE - def.height;
    switch (u.kind) {
      case "infantry":
      case "engineer":
        ctx.fillStyle = color;
        ctx.fillRect(u.x - 3, y, 6, def.height);
        if (u.kind === "engineer") {
          ctx.fillStyle = theme.fgFull;
          ctx.fillRect(u.x - 1, y + 4, 2, 6);
          ctx.fillRect(u.x - 3, y + 6, 6, 2);
        }
        break;
      case "missile-van":
        ctx.fillStyle = color;
        ctx.fillRect(u.x - 11, y + 2, 22, 10);
        ctx.fillRect(u.x - 9, y, 12, 4); // cab
        break;
      case "tank":
        ctx.fillStyle = color;
        ctx.fillRect(u.x - 12, y + 6, 24, 6); // treads
        ctx.fillRect(u.x - 8, y + 2, 16, 6); // body
        ctx.fillRect(u.x - 2, y - 2, 4, 6); // turret
        // Tank barrel points in the side's marching direction, which is
        // a sim-side fact (player marches +x, enemy marches -x). This is
        // independent of viewSide — the joiner's tanks still march left
        // in world space.
        ctx.fillRect(u.x + (u.side === "player" ? 2 : -10), y, 8, 2); // barrel
        break;
      case "missile-launcher":
        ctx.fillStyle = color;
        ctx.fillRect(u.x - 9, y + 8, 18, 4); // base
        ctx.fillRect(u.x - 1, y, 2, 12); // mast
        ctx.fillRect(u.x - 6, y - 2, 12, 4); // tube
        break;
    }
  }
}

// Mini-radar: a top strip that maps the whole WORLD_W into the radar
// canvas width. Shows bases, bunkers, units, helicopter blips, and the
// current camera viewport rectangle.
export function renderRadar(
  ctx: CanvasCtx,
  game: { state: Pick<ChopperState, "bunkers" | "bases" | "units" | "helicopters"> },
  camera: { x: number; w: number },
  theme: ChopperTheme,
  viewSide = "player",
) {
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  // Ground line (full width)
  ctx.fillStyle = theme.fgSoft;
  ctx.fillRect(0, H - 4, W, 4);
  // Bunkers
  for (const b of game.state.bunkers) {
    const x = (b.x / WORLD_W) * W;
    const w = b.super ? 4 : 2;
    ctx.fillStyle =
      b.owner === "neutral"
        ? theme.fgDim
        : isMyColor(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull;
    ctx.fillRect(x - w / 2, H - 12, w, 8);
  }
  // Bases
  for (const base of game.state.bases) {
    const x = (base.x / WORLD_W) * W;
    ctx.fillStyle = isMyColor(base.side, viewSide) ? theme.fgFull : theme.accentFull;
    ctx.fillRect(x - 4, H - 14, 8, 12);
  }
  // Units (Task 10 will populate game.state.units; harmless when empty)
  for (const u of game.state.units) {
    const x = (u.x / WORLD_W) * W;
    ctx.fillStyle = isMyColor(u.side, viewSide) ? theme.fgFull : theme.accentFull;
    ctx.fillRect(x - 1, H - 8, 2, 2);
  }
  // Helicopter blips
  for (const h of game.state.helicopters) {
    if (!h.alive) continue;
    const x = (h.x / WORLD_W) * W;
    ctx.fillStyle = isMyColor(h.side, viewSide) ? theme.fgFull : theme.accentFull;
    ctx.fillRect(x - 2, 2, 4, 4);
  }
  // Camera viewport rectangle
  const vpX = (camera.x / WORLD_W) * W;
  const vpW = (camera.w / WORLD_W) * W;
  ctx.strokeStyle = theme.fgDim;
  ctx.lineWidth = 1;
  ctx.strokeRect(vpX, 1, vpW, H - 2);
}

// Sky gradient. Drawn in SCREEN space (caller resets transform).
// Tutorial keeps the sky bright — no night dimming — so new players
// always have full visibility. The gradient covers only the upper 70%
// of the canvas; the lower ground band is drawn by drawGround() later
// under the world transform.
function drawSky(ctx: CanvasCtx, theme: ChopperTheme, tMs: number, difficulty: string) {
  const { canvas } = ctx;
  const night = difficulty === "tutorial" ? 0 : dayNightFactor(tMs);
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height * 0.7);
  g.addColorStop(0, `rgb(${theme.accent} / ${0.08 * (1 - night) + 0.02})`);
  g.addColorStop(1, `rgb(${theme.fg} / ${0.04 + 0.1 * night})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

// Distant ridges drawn in SCREEN space. `offset` is camera.x * 0.4 so
// they scroll at 40% of foreground speed — classic parallax. The wave
// uses sin(worldX * k) so a continuous worldX produces a stable
// silhouette regardless of where the camera is.
function drawRidges(ctx: CanvasCtx, offset: number, theme: ChopperTheme) {
  const { canvas } = ctx;
  const yScale = canvas.height / 360;
  ctx.fillStyle = `rgb(${theme.fg} / 0.12)`;
  ctx.beginPath();
  ctx.moveTo(0, GROUND_LINE * yScale);
  const step = 30;
  for (let x = 0; x <= canvas.width + step; x += step) {
    const worldX = x + offset;
    const y = (GROUND_LINE - 40 + Math.sin(worldX * 0.012) * 18) * yScale;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(canvas.width, canvas.height);
  ctx.lineTo(0, canvas.height);
  ctx.closePath();
  ctx.fill();
}

// Drifting clouds drawn in SCREEN space. Each cloud sweeps across the
// canvas at 60% of foreground parallax plus an absolute drift driven
// by tMs. The modulo wraps the world so the clouds never bunch up at
// the far edges of the level.
function drawClouds(ctx: CanvasCtx, offset: number, theme: ChopperTheme, tMs: number) {
  const { canvas } = ctx;
  ctx.fillStyle = `rgb(${theme.fg} / 0.10)`;
  const span = canvas.width + 200;
  for (let i = 0; i < 6; i++) {
    // Distribute clouds across one viewport-span plus a 100-px gutter,
    // then shift -100 so a fraction always peeks in from either edge.
    let baseX = ((i * 800 - (offset % 800) + tMs * 0.005) % span) - 100;
    if (baseX < -100) baseX += span;
    const baseY = 30 + 12 * i;
    ctx.beginPath();
    ctx.ellipse(baseX, baseY, 60, 16, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}
