// Chopper rendering. One frame == one call to renderFrame(ctx, game,
// camera, theme). Camera is { x, y, w, h } in world coords; we
// translate the ctx so all draws can use world coordinates directly.
// Theme is the result of readTheme(win) (cached at frame granularity
// by the caller so we don't hit getComputedStyle 100 times).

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

// The theme object every draw helper receives — pre-computed by the driver
// from the window's CSS custom properties.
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

// `viewSide` is the side this peer identifies as. In single-player the
// player is always 'player'. In a Net Battle the joiner's helicopter is
// the host's 'enemy' — passing viewSide='enemy' flips the color mapping
// so the joiner sees themselves as --c-fg on the left of the radar.
export function renderFrame(
  ctx: unknown,
  game: { state: ChopperState },
  camera: { x: number; w: number; h: number },
  theme: ChopperTheme,
  viewSide = "player",
) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  const { canvas } = c;
  c.clearRect(0, 0, canvas.width, canvas.height);

  // Backdrop layers in SCREEN space (identity transform), so the
  // gradient fills the visible canvas and parallax can multiply
  // camera.x by an arbitrary factor without the world transform
  // re-applying it. These run before the world transform below.
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  drawSky(c, theme, game.state.tMs, game.state.difficulty);
  drawRidges(c, camera.x * 0.4, theme);
  drawClouds(c, camera.x * 0.6, theme, game.state.tMs);
  c.restore();

  // World→screen transform: world coords are (cameraX..cameraX+camera.w).
  // We scale to fit the canvas width.
  const sx = canvas.width / camera.w;
  const sy = canvas.height / camera.h;
  c.save();
  c.scale(sx, sy);
  c.translate(-camera.x, 0);

  drawGround(c, theme);
  drawBunkers(c, game.state.bunkers, theme, viewSide);
  drawBases(c, game.state.bases, theme, viewSide);
  drawTurrets(c, game.state.turrets, theme);
  drawUnits(c, game.state.units, theme, viewSide);
  drawHelicopters(c, game.state.helicopters, theme, game.state.tMs, viewSide);
  drawParachutes(c, game.state.parachutes, theme, viewSide);
  drawBullets(c, game.state.bullets, theme, viewSide);
  drawBombs(c, game.state.bombs, theme);
  drawMissiles(c, game.state.missiles, theme, viewSide);
  drawExplosions(c, game.state.explosions, theme);

  c.restore();
}

// Should this unit render in the local peer's "own" color? When viewSide
// is 'enemy' (a joiner peering at host-owned state), the 'enemy' side IS
// the local peer; otherwise 'player' is local. The result drives every
// fg-vs-accent color decision in this module.
function isMyColor(unitSide: string, viewSide: string) {
  if (viewSide === "enemy") return unitSide === "enemy";
  return unitSide === "player";
}

function drawBullets(ctx: unknown, bullets: Bullet[], theme: ChopperTheme, viewSide: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const b of bullets) {
    c.fillStyle = isMyColor(b.side, viewSide) ? theme.fgFull : theme.accentFull;
    c.fillRect(b.x - 2, b.y - 1, 4, 2);
  }
}

function drawBombs(ctx: unknown, bombs: Bomb[], theme: ChopperTheme) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const b of bombs) {
    c.fillStyle = theme.fgFull;
    c.fillRect(b.x - 2, b.y - 4, 4, 8);
  }
}

function drawMissiles(ctx: unknown, missiles: Missile[], theme: ChopperTheme, viewSide: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const m of missiles) {
    c.save();
    c.translate(m.x, m.y);
    c.rotate(m.angle);
    const mine = isMyColor(m.side, viewSide);
    c.fillStyle = mine ? theme.fgFull : theme.accentFull;
    c.fillRect(-5, -2, 10, 4);
    // Tail
    c.fillStyle = `rgb(${mine ? theme.fg : theme.accent} / 0.4)`;
    c.fillRect(-10, -1, 5, 2);
    c.restore();
  }
}

function drawExplosions(ctx: unknown, explosions: Explosion[], theme: ChopperTheme) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const e of explosions) {
    const t = e.t / 280;
    const r = e.r * (0.4 + 0.6 * t);
    c.strokeStyle = `rgb(${theme.fg} / ${1 - t})`;
    c.lineWidth = 2;
    c.beginPath();
    c.arc(e.x, e.y, r, 0, Math.PI * 2);
    c.stroke();
    // 6 outward-flung particles
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const px = e.x + Math.cos(a) * r;
      const py = e.y + Math.sin(a) * r;
      c.fillStyle = `rgb(${theme.accent} / ${1 - t})`;
      c.fillRect(px - 1, py - 1, 2, 2);
    }
  }
}

function drawHelicopters(
  ctx: unknown,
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
  ctx: unknown,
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
  ctx: unknown,
  cx: number,
  topY: number,
  w: number,
  frac: number,
  theme: ChopperTheme,
) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  c.fillStyle = theme.fgSoft;
  c.fillRect(cx - w / 2, topY, w, 3);
  c.fillStyle = frac > 0.4 ? theme.fgFull : theme.accentFull;
  c.fillRect(cx - w / 2, topY, w * frac, 3);
}

function drawGround(ctx: unknown, theme: ChopperTheme) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  c.fillStyle = theme.fgGround;
  c.fillRect(0, GROUND_LINE, WORLD_W, 360 - GROUND_LINE);
  // Ground line
  c.strokeStyle = theme.fgDim;
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(0, GROUND_LINE);
  c.lineTo(WORLD_W, GROUND_LINE);
  c.stroke();
}

function drawBunkers(ctx: unknown, bunkers: Bunker[], theme: ChopperTheme, viewSide: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const b of bunkers) {
    const w = b.super ? 80 : 40;
    const h = b.super ? 36 : 22;
    const x = b.x - w / 2;
    const y = GROUND_LINE - h;
    c.fillStyle =
      b.owner === "neutral"
        ? theme.fgDim
        : isMyColor(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull;
    c.fillRect(x, y, w, h);
    // Slit window
    c.fillStyle = `rgb(0 0 0 / 0.5)`;
    c.fillRect(x + w * 0.2, y + h * 0.3, w * 0.6, 3);
    // HP bar — shown when damaged.
    const maxHp = b.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
    if (b.hp < maxHp) drawHpBar(ctx, b.x, y - 6, b.super ? 60 : 30, b.hp / maxHp, theme);
  }
}

function drawBases(ctx: unknown, bases: Base[], theme: ChopperTheme, viewSide: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const base of bases) {
    const x = base.x - BASE_WIDTH / 2;
    const y = GROUND_LINE - 60;
    c.fillStyle = isMyColor(base.side, viewSide) ? theme.fgFull : theme.accentFull;
    c.fillRect(x, y, BASE_WIDTH, 60);
    // Landing pad (top, flat 60-px segment in the center)
    c.fillStyle = theme.fgDim;
    c.fillRect(base.x - 30, y - 4, 60, 4);
    // Antenna
    c.strokeStyle = theme.fgDim;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(base.x, y - 4);
    c.lineTo(base.x, y - 30);
    c.stroke();
    // HP bar — shown when damaged.
    if (base.hp < BASE_HP_MAX) drawHpBar(ctx, base.x, y - 38, 80, base.hp / BASE_HP_MAX, theme);
  }
}

function drawTurrets(ctx: unknown, turrets: Turret[], theme: ChopperTheme) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const t of turrets) {
    if (!t.alive) continue;
    const baseY = GROUND_LINE - 12;
    c.fillStyle = theme.accentFull;
    c.fillRect(t.x - 6, baseY, 12, 12);
    // Aim barrel at _target if any, else straight up.
    let angle = -Math.PI / 2;
    if (t._target) {
      const dx = t._target.x - t.x;
      const dy = t._target.y - baseY;
      angle = Math.atan2(dy, dx);
    }
    c.save();
    c.translate(t.x, baseY);
    c.rotate(angle);
    c.fillRect(0, -1, 14, 2);
    c.restore();
    // HP bar when damaged.
    if (t.hp < TURRET_HP_MAX) drawHpBar(ctx, t.x, baseY - 6, 18, t.hp / TURRET_HP_MAX, theme);
  }
}

function drawUnits(ctx: unknown, units: Unit[], theme: ChopperTheme, viewSide: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  for (const u of units) {
    const def = UNITS[u.kind as keyof typeof UNITS];
    const color = isMyColor(u.side, viewSide) ? theme.fgFull : theme.accentFull;
    const y = GROUND_LINE - def.height;
    switch (u.kind) {
      case "infantry":
      case "engineer":
        c.fillStyle = color;
        c.fillRect(u.x - 3, y, 6, def.height);
        if (u.kind === "engineer") {
          c.fillStyle = theme.fgFull;
          c.fillRect(u.x - 1, y + 4, 2, 6);
          c.fillRect(u.x - 3, y + 6, 6, 2);
        }
        break;
      case "missile-van":
        c.fillStyle = color;
        c.fillRect(u.x - 11, y + 2, 22, 10);
        c.fillRect(u.x - 9, y, 12, 4); // cab
        break;
      case "tank":
        c.fillStyle = color;
        c.fillRect(u.x - 12, y + 6, 24, 6); // treads
        c.fillRect(u.x - 8, y + 2, 16, 6); // body
        c.fillRect(u.x - 2, y - 2, 4, 6); // turret
        // Tank barrel points in the side's marching direction, which is
        // a sim-side fact (player marches +x, enemy marches -x). This is
        // independent of viewSide — the joiner's tanks still march left
        // in world space.
        c.fillRect(u.x + (u.side === "player" ? 2 : -10), y, 8, 2); // barrel
        break;
      case "missile-launcher":
        c.fillStyle = color;
        c.fillRect(u.x - 9, y + 8, 18, 4); // base
        c.fillRect(u.x - 1, y, 2, 12); // mast
        c.fillRect(u.x - 6, y - 2, 12, 4); // tube
        break;
    }
  }
}

// Mini-radar: a top strip that maps the whole WORLD_W into the radar
// canvas width. Shows bases, bunkers, units, helicopter blips, and the
// current camera viewport rectangle.
export function renderRadar(
  ctx: unknown,
  game: { state: Pick<ChopperState, "bunkers" | "bases" | "units" | "helicopters"> },
  camera: { x: number; w: number },
  theme: ChopperTheme,
  viewSide = "player",
) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  const { width: W, height: H } = c.canvas;
  c.clearRect(0, 0, W, H);
  // Ground line (full width)
  c.fillStyle = theme.fgSoft;
  c.fillRect(0, H - 4, W, 4);
  // Bunkers
  for (const b of game.state.bunkers) {
    const x = (b.x / WORLD_W) * W;
    const w = b.super ? 4 : 2;
    c.fillStyle =
      b.owner === "neutral"
        ? theme.fgDim
        : isMyColor(b.owner, viewSide)
          ? theme.fgFull
          : theme.accentFull;
    c.fillRect(x - w / 2, H - 12, w, 8);
  }
  // Bases
  for (const base of game.state.bases) {
    const x = (base.x / WORLD_W) * W;
    c.fillStyle = isMyColor(base.side, viewSide) ? theme.fgFull : theme.accentFull;
    c.fillRect(x - 4, H - 14, 8, 12);
  }
  // Units (Task 10 will populate game.state.units; harmless when empty)
  for (const u of game.state.units) {
    const x = (u.x / WORLD_W) * W;
    c.fillStyle = isMyColor(u.side, viewSide) ? theme.fgFull : theme.accentFull;
    c.fillRect(x - 1, H - 8, 2, 2);
  }
  // Helicopter blips
  for (const h of game.state.helicopters) {
    if (!h.alive) continue;
    const x = (h.x / WORLD_W) * W;
    c.fillStyle = isMyColor(h.side, viewSide) ? theme.fgFull : theme.accentFull;
    c.fillRect(x - 2, 2, 4, 4);
  }
  // Camera viewport rectangle
  const vpX = (camera.x / WORLD_W) * W;
  const vpW = (camera.w / WORLD_W) * W;
  c.strokeStyle = theme.fgDim;
  c.lineWidth = 1;
  c.strokeRect(vpX, 1, vpW, H - 2);
}

// Sky gradient. Drawn in SCREEN space (caller resets transform).
// Tutorial keeps the sky bright — no night dimming — so new players
// always have full visibility. The gradient covers only the upper 70%
// of the canvas; the lower ground band is drawn by drawGround() later
// under the world transform.
function drawSky(ctx: unknown, theme: ChopperTheme, tMs: number, difficulty: string) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  const canvas = (c as unknown as Record<string, unknown>).canvas as unknown as Record<
    string,
    unknown
  >;
  const night = difficulty === "tutorial" ? 0 : dayNightFactor(tMs);
  const g = c.createLinearGradient(0, 0, 0, (canvas.height as unknown as number) * 0.7);
  g.addColorStop(0, `rgb(${theme.accent} / ${0.08 * (1 - night) + 0.02})`);
  g.addColorStop(1, `rgb(${theme.fg} / ${0.04 + 0.1 * night})`);
  c.fillStyle = g;
  c.fillRect(0, 0, canvas.width as unknown as number, canvas.height as unknown as number);
}

// Distant ridges drawn in SCREEN space. `offset` is camera.x * 0.4 so
// they scroll at 40% of foreground speed — classic parallax. The wave
// uses sin(worldX * k) so a continuous worldX produces a stable
// silhouette regardless of where the camera is.
function drawRidges(ctx: unknown, offset: number, theme: ChopperTheme) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  const canvas = (c as unknown as Record<string, unknown>).canvas as unknown as Record<
    string,
    unknown
  >;
  const yScale = (canvas.height as unknown as number) / 360;
  c.fillStyle = `rgb(${theme.fg} / 0.12)`;
  c.beginPath();
  c.moveTo(0, GROUND_LINE * yScale);
  const step = 30;
  for (let x = 0; x <= (canvas.width as unknown as number) + step; x += step) {
    const worldX = x + offset;
    const y = (GROUND_LINE - 40 + Math.sin(worldX * 0.012) * 18) * yScale;
    c.lineTo(x, y);
  }
  c.lineTo(canvas.width as unknown as number, canvas.height as unknown as number);
  c.lineTo(0, canvas.height as unknown as number);
  c.closePath();
  c.fill();
}

// Drifting clouds drawn in SCREEN space. Each cloud sweeps across the
// canvas at 60% of foreground parallax plus an absolute drift driven
// by tMs. The modulo wraps the world so the clouds never bunch up at
// the far edges of the level.
function drawClouds(ctx: unknown, offset: number, theme: ChopperTheme, tMs: number) {
  const c = ctx as OffscreenCanvasRenderingContext2D;
  const canvas = (c as unknown as Record<string, unknown>).canvas as unknown as Record<
    string,
    unknown
  >;
  c.fillStyle = `rgb(${theme.fg} / 0.10)`;
  const span = (canvas.width as unknown as number) + 200;
  for (let i = 0; i < 6; i++) {
    // Distribute clouds across one viewport-span plus a 100-px gutter,
    // then shift -100 so a fraction always peeks in from either edge.
    let baseX = ((i * 800 - (offset % 800) + tMs * 0.005) % span) - 100;
    if (baseX < -100) baseX += span;
    const baseY = 30 + 12 * i;
    c.beginPath();
    c.ellipse(baseX, baseY, 60, 16, 0, 0, Math.PI * 2);
    c.fill();
  }
}
