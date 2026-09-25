// Asteroids. Vector-style ship, screen-wrap physics, asteroids split on hit,
// occasional UFO shoots back. Drawn as thin strokes over a starfield so the
// classic 1979 silhouette reads clearly at any window size.
//
// Coordinates are in canvas-space pixels; everything wraps at edges. Speeds
// are tuned in px/sec and integrated by the dtMs passed each frame.

import type {
  ToyHost,
  CreateGameOpts,
  ToyGameHandle,
} from "../../../sdk/lib/toy-shell/internal/types.ts";
import { onGlobalKeys, onWindowBlur, type KeySample } from "../../../sdk/platform/input.ts";
import { rgbColor, type CanvasPrimitive } from "../../../sdk/gui/toolkit.ts";
import type { CanvasPathCommand } from "../../../sdk/platform/renderer/types.ts";

const SHIP_RADIUS = 9;
const SHIP_THRUST = 220; // px/sec² along facing
const SHIP_TURN = Math.PI * 1.8; // rad/sec
const SHIP_DRAG = 0.55; // velocity multiplier per sec at unit drag
const SHIP_MAX_SPEED = 340;
const SHIP_RESPAWN_INVUL_MS = 2200;
const SHIP_DEATH_MS = 1600;

const BULLET_SPEED = 460;
const BULLET_LIFE_MS = 900;
const BULLET_COOLDOWN_MS = 180;
const MAX_BULLETS = 4;

const ASTEROID_SIZES = [
  { r: 42, score: 20, speedMin: 18, speedMax: 50 }, // large
  { r: 22, score: 50, speedMin: 30, speedMax: 80 }, // medium
  { r: 11, score: 100, speedMin: 50, speedMax: 130 }, // small
];

const UFO_SIZES = [
  { r: 18, score: 200, speed: 90, fireMs: 1100, accuracy: 0.55 }, // large
  { r: 10, score: 1000, speed: 140, fireMs: 900, accuracy: 0.92 }, // small
];
const UFO_BULLET_SPEED = 380;
const UFO_BULLET_LIFE_MS = 1400;
const UFO_SPAWN_MIN_MS = 9000;
const UFO_SPAWN_MAX_MS = 18000;
const UFO_TURN_CHANCE_PER_SEC = 0.6;

const EXTRA_LIFE_EVERY = 10000;
const STARTING_LIVES = 3;
const LEVEL_START_COUNT = 4; // large asteroids on level 1
const LEVEL_COUNT_PER_STEP = 1; // +1 per level
const LEVEL_MAX_LARGE = 11;

const HYPERSPACE_FAIL_CHANCE = 0.1;

function rand(a: number, b: number) {
  return a + Math.random() * (b - a);
}
function wrap(v: number, max: number) {
  return ((v % max) + max) % max;
}
function dist2(ax: number, ay: number, bx: number, by: number) {
  const dx = ax - bx,
    dy = ay - by;
  return dx * dx + dy * dy;
}

// Random-looking asteroid silhouettes: a base circle perturbed by per-vertex
// radius jitter. Stored as unit-radius polygons; render scales by .r.
function makeAsteroidShape(rng = Math.random) {
  const verts = 9 + Math.floor(rng() * 4);
  const pts = [];
  for (let i = 0; i < verts; i++) {
    const a = (i / verts) * Math.PI * 2;
    const r = 0.72 + rng() * 0.46;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

export function createGame(host: ToyHost, opts: CreateGameOpts = {}): ToyGameHandle {
  const onState = opts.onState || null;
  // ── World state ─────────────────────────────────────────────────────
  let W = host.getWidth();
  let H = host.getHeight();

  type Ship = {
    x: number;
    y: number;
    angle: number;
    vx: number;
    vy: number;
    thrusting: boolean;
    invulMs: number;
  };
  type Rock = ReturnType<typeof makeAsteroid>;
  type Ufo = {
    tier: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    turnTimerMs: number;
    fireTimerMs: number;
    r: number;
  };
  type Bullet = { x: number; y: number; vx: number; vy: number; ageMs: number };
  type Particle = {
    x: number;
    y: number;
    vx: number;
    vy: number;
    lifeMs: number;
    ageMs: number;
    len: number;
  };
  let ship: Ship | null = null;
  let bullets: Bullet[] = [];
  let asteroids: Rock[] = [];
  let ufo: Ufo | null = null;
  let ufoBullets: Bullet[] = [];
  let particles: Particle[] = []; // simple line-particle explosions

  let score = 0;
  let lives = STARTING_LIVES;
  let level = 1;
  let nextExtraLife = EXTRA_LIFE_EVERY;
  let phase = "play"; // 'play' | 'paused' | 'gameover' | 'dying' | 'respawn'

  function publishState() {
    if (!onState) return;
    onState({ score, lives, level, phase });
  }
  let phaseTimerMs = 0;
  let ufoSpawnTimerMs = rand(UFO_SPAWN_MIN_MS, UFO_SPAWN_MAX_MS);

  const keys = new Set<string>();
  let fireCooldownMs = 0;
  let hyperspaceCooldownMs = 0;

  let lastT = 0;
  let rafId: number | null = null;
  let destroyed = false;

  // Pre-rendered starfield positions, regenerated on resize so density stays
  // even on big windows.
  let stars: { x: number; y: number; s: number; a: number }[] = [];

  function regenStars() {
    const density = 1 / 5000; // stars per px²
    const count = Math.max(40, Math.floor(W * H * density));
    stars = Array.from({ length: count });
    for (let i = 0; i < count; i++) {
      stars[i] = {
        x: Math.random() * W,
        y: Math.random() * H,
        s: Math.random() < 0.15 ? 2 : 1,
        a: 0.25 + Math.random() * 0.55,
      };
    }
  }

  function resetShip() {
    ship = {
      x: W / 2,
      y: H / 2,
      vx: 0,
      vy: 0,
      angle: -Math.PI / 2,
      thrusting: false,
      invulMs: SHIP_RESPAWN_INVUL_MS,
    };
  }

  function clearWorld() {
    bullets = [];
    asteroids = [];
    ufo = null;
    ufoBullets = [];
    particles = [];
  }

  // Spawn N large asteroids around the edges, away from the ship.
  function spawnLevelAsteroids(n: number) {
    for (let i = 0; i < n; i++) {
      let x,
        y,
        tries = 0;
      do {
        x = Math.random() * W;
        y = Math.random() * H;
        tries++;
      } while (tries < 20 && ship && dist2(x, y, ship.x, ship.y) < 160 * 160);
      asteroids.push(makeAsteroid(0, x, y));
    }
  }

  function makeAsteroid(tier: number, x: number, y: number, vx?: number, vy?: number) {
    const cfg = ASTEROID_SIZES[tier];
    const speed = rand(cfg.speedMin, cfg.speedMax);
    const a = Math.random() * Math.PI * 2;
    return {
      tier,
      x,
      y,
      vx: vx ?? Math.cos(a) * speed,
      vy: vy ?? Math.sin(a) * speed,
      r: cfg.r,
      spin: rand(-1.2, 1.2),
      rot: Math.random() * Math.PI * 2,
      shape: makeAsteroidShape(),
    };
  }

  function startLevel() {
    const n = Math.min(LEVEL_MAX_LARGE, LEVEL_START_COUNT + (level - 1) * LEVEL_COUNT_PER_STEP);
    clearWorld();
    spawnLevelAsteroids(n);
    resetShip();
    ufoSpawnTimerMs = rand(UFO_SPAWN_MIN_MS, UFO_SPAWN_MAX_MS);
  }

  function fullReset() {
    score = 0;
    lives = STARTING_LIVES;
    level = 1;
    nextExtraLife = EXTRA_LIFE_EVERY;
    phase = "play";
    phaseTimerMs = 0;
    startLevel();
    publishState();
  }

  // ── Scoring ─────────────────────────────────────────────────────────
  function addScore(n: number) {
    score += n;
    if (score >= nextExtraLife) {
      lives += 1;
      nextExtraLife += EXTRA_LIFE_EVERY;
    }
    publishState();
  }

  // ── Particle explosions ─────────────────────────────────────────────
  function spawnExplosion(x: number, y: number, n: number, speed = 90, lifeMs = 700) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.4 + Math.random() * 0.8);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        lifeMs,
        ageMs: 0,
        len: 3 + Math.random() * 4,
      });
    }
  }

  // ── Ship actions ────────────────────────────────────────────────────
  function fireBullet() {
    if (!ship || phase !== "play") return;
    if (fireCooldownMs > 0) return;
    if (bullets.length >= MAX_BULLETS) return;
    fireCooldownMs = BULLET_COOLDOWN_MS;
    const cos = Math.cos(ship.angle),
      sin = Math.sin(ship.angle);
    bullets.push({
      x: ship.x + cos * SHIP_RADIUS,
      y: ship.y + sin * SHIP_RADIUS,
      vx: ship.vx + cos * BULLET_SPEED,
      vy: ship.vy + sin * BULLET_SPEED,
      ageMs: 0,
    });
  }

  function hyperspace() {
    if (!ship || phase !== "play") return;
    if (hyperspaceCooldownMs > 0) return;
    hyperspaceCooldownMs = 1500;
    ship.x = rand(20, W - 20);
    ship.y = rand(20, H - 20);
    ship.vx = 0;
    ship.vy = 0;
    // Classic Asteroids hyperspace: small chance of materializing inside
    // a rock. We model it as instant death; player chose the risk.
    if (Math.random() < HYPERSPACE_FAIL_CHANCE) killShip();
  }

  function killShip() {
    if (!ship || phase !== "play") return;
    spawnExplosion(ship.x, ship.y, 18, 130, 900);
    phase = "dying";
    phaseTimerMs = SHIP_DEATH_MS;
    lives -= 1;
    publishState();
  }

  // ── UFO ─────────────────────────────────────────────────────────────
  function spawnUfo() {
    const small = score > 4000 ? 0.6 : 0.2;
    const tier = Math.random() < small ? 1 : 0;
    const cfg = UFO_SIZES[tier];
    const fromLeft = Math.random() < 0.5;
    ufo = {
      tier,
      x: fromLeft ? -cfg.r : W + cfg.r,
      y: rand(H * 0.15, H * 0.85),
      vx: (fromLeft ? 1 : -1) * cfg.speed,
      vy: 0,
      r: cfg.r,
      fireTimerMs: cfg.fireMs,
      turnTimerMs: 1000,
    };
  }

  function ufoFire() {
    if (!ufo || !ship) return;
    const cfg = UFO_SIZES[ufo.tier];
    let angle;
    if (Math.random() < cfg.accuracy) {
      // Aim at ship, with a small jitter so small UFOs feel deadly but
      // not unfair.
      angle = Math.atan2(ship.y - ufo.y, ship.x - ufo.x);
      angle += rand(-0.12, 0.12) * (1 - cfg.accuracy);
    } else {
      angle = Math.random() * Math.PI * 2;
    }
    ufoBullets.push({
      x: ufo.x,
      y: ufo.y,
      vx: Math.cos(angle) * UFO_BULLET_SPEED,
      vy: Math.sin(angle) * UFO_BULLET_SPEED,
      ageMs: 0,
    });
  }

  // ── Integration ─────────────────────────────────────────────────────
  function tick(dtMs: number) {
    const dt = dtMs / 1000;

    if (phase === "paused" || phase === "gameover") return;

    if (phase === "dying") {
      phaseTimerMs -= dtMs;
      if (phaseTimerMs <= 0) {
        if (lives <= 0) {
          phase = "gameover";
        } else {
          phase = "play";
          resetShip();
        }
        publishState();
      }
    }

    fireCooldownMs = Math.max(0, fireCooldownMs - dtMs);
    hyperspaceCooldownMs = Math.max(0, hyperspaceCooldownMs - dtMs);

    // ── Ship input ────────────────────────────────────────────────────
    if (ship && phase === "play") {
      if (keys.has("ArrowLeft") || keys.has("a") || keys.has("A")) {
        ship.angle -= SHIP_TURN * dt;
      }
      if (keys.has("ArrowRight") || keys.has("d") || keys.has("D")) {
        ship.angle += SHIP_TURN * dt;
      }
      const thrustNow = keys.has("ArrowUp") || keys.has("w") || keys.has("W");
      ship.thrusting = thrustNow;
      if (thrustNow) {
        ship.vx += Math.cos(ship.angle) * SHIP_THRUST * dt;
        ship.vy += Math.sin(ship.angle) * SHIP_THRUST * dt;
        const sp = Math.hypot(ship.vx, ship.vy);
        if (sp > SHIP_MAX_SPEED) {
          ship.vx = (ship.vx / sp) * SHIP_MAX_SPEED;
          ship.vy = (ship.vy / sp) * SHIP_MAX_SPEED;
        }
      }
      // Mild drag so the ship doesn't slide forever.
      const drag = Math.exp(-(1 - SHIP_DRAG) * dt);
      ship.vx *= drag;
      ship.vy *= drag;
    }

    // ── Ship motion ───────────────────────────────────────────────────
    if (ship) {
      ship.x = wrap(ship.x + ship.vx * dt, W);
      ship.y = wrap(ship.y + ship.vy * dt, H);
      if (ship.invulMs > 0) ship.invulMs = Math.max(0, ship.invulMs - dtMs);
    }

    // ── Asteroids motion ─────────────────────────────────────────────
    for (const a of asteroids) {
      a.x = wrap(a.x + a.vx * dt, W);
      a.y = wrap(a.y + a.vy * dt, H);
      a.rot += a.spin * dt;
    }

    // ── Bullets motion ───────────────────────────────────────────────
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.ageMs += dtMs;
      if (b.ageMs >= BULLET_LIFE_MS) {
        bullets.splice(i, 1);
        continue;
      }
      b.x = wrap(b.x + b.vx * dt, W);
      b.y = wrap(b.y + b.vy * dt, H);
    }

    // ── UFO ──────────────────────────────────────────────────────────
    if (!ufo && phase === "play") {
      ufoSpawnTimerMs -= dtMs;
      if (ufoSpawnTimerMs <= 0) spawnUfo();
    }
    if (ufo) {
      ufo.x += ufo.vx * dt;
      ufo.y = wrap(ufo.y + ufo.vy * dt, H);
      ufo.turnTimerMs -= dtMs;
      if (ufo.turnTimerMs <= 0) {
        ufo.turnTimerMs = 600 + Math.random() * 900;
        if (Math.random() < UFO_TURN_CHANCE_PER_SEC) {
          ufo.vy = rand(-1, 1) * UFO_SIZES[ufo.tier].speed * 0.6;
        }
      }
      ufo.fireTimerMs -= dtMs;
      if (ufo.fireTimerMs <= 0 && phase === "play") {
        ufo.fireTimerMs = UFO_SIZES[ufo.tier].fireMs * (0.7 + Math.random() * 0.6);
        ufoFire();
      }
      // Off-screen on the side it's flying toward → despawn quietly.
      if ((ufo.vx > 0 && ufo.x > W + ufo.r + 4) || (ufo.vx < 0 && ufo.x < -ufo.r - 4)) {
        ufo = null;
        ufoSpawnTimerMs = rand(UFO_SPAWN_MIN_MS, UFO_SPAWN_MAX_MS);
      }
    }

    for (let i = ufoBullets.length - 1; i >= 0; i--) {
      const b = ufoBullets[i];
      b.ageMs += dtMs;
      if (b.ageMs >= UFO_BULLET_LIFE_MS) {
        ufoBullets.splice(i, 1);
        continue;
      }
      b.x = wrap(b.x + b.vx * dt, W);
      b.y = wrap(b.y + b.vy * dt, H);
    }

    // ── Particles ────────────────────────────────────────────────────
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.ageMs += dtMs;
      if (p.ageMs >= p.lifeMs) {
        particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.985;
      p.vy *= 0.985;
    }

    // ── Collisions ───────────────────────────────────────────────────

    // Bullet × asteroid.
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      for (let j = asteroids.length - 1; j >= 0; j--) {
        const a = asteroids[j];
        if (dist2(b.x, b.y, a.x, a.y) <= a.r * a.r) {
          bullets.splice(i, 1);
          breakAsteroid(j);
          break;
        }
      }
    }

    // Bullet × UFO.
    if (ufo) {
      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        if (dist2(b.x, b.y, ufo.x, ufo.y) <= ufo.r * ufo.r) {
          bullets.splice(i, 1);
          addScore(UFO_SIZES[ufo.tier].score);
          spawnExplosion(ufo.x, ufo.y, 14, 140, 800);
          ufo = null;
          ufoSpawnTimerMs = rand(UFO_SPAWN_MIN_MS, UFO_SPAWN_MAX_MS);
          break;
        }
      }
    }

    // UFO bullet × ship.
    if (ship && phase === "play" && ship.invulMs <= 0) {
      for (let i = ufoBullets.length - 1; i >= 0; i--) {
        const b = ufoBullets[i];
        if (dist2(b.x, b.y, ship.x, ship.y) <= SHIP_RADIUS * SHIP_RADIUS) {
          ufoBullets.splice(i, 1);
          killShip();
          break;
        }
      }
    }

    // Asteroid × ship.
    if (ship && phase === "play" && ship.invulMs <= 0) {
      for (let j = asteroids.length - 1; j >= 0; j--) {
        const a = asteroids[j];
        const rr = a.r + SHIP_RADIUS * 0.7;
        if (dist2(a.x, a.y, ship.x, ship.y) <= rr * rr) {
          breakAsteroid(j);
          killShip();
          break;
        }
      }
    }

    // UFO × ship.
    if (ship && ufo && phase === "play" && ship.invulMs <= 0) {
      const rr = ufo.r + SHIP_RADIUS * 0.7;
      if (dist2(ufo.x, ufo.y, ship.x, ship.y) <= rr * rr) {
        spawnExplosion(ufo.x, ufo.y, 14, 140, 800);
        ufo = null;
        ufoSpawnTimerMs = rand(UFO_SPAWN_MIN_MS, UFO_SPAWN_MAX_MS);
        killShip();
      }
    }

    // ── Level clear ──────────────────────────────────────────────────
    if (asteroids.length === 0 && !ufo && phase === "play") {
      level += 1;
      // Brief pause for the wave-clear feel — reuse phaseTimer.
      phase = "respawn";
      phaseTimerMs = 900;
      publishState();
    }
    if (phase === "respawn") {
      phaseTimerMs -= dtMs;
      if (phaseTimerMs <= 0) {
        startLevel();
        phase = "play";
      }
    }
  }

  function breakAsteroid(index: number) {
    const a = asteroids[index];
    asteroids.splice(index, 1);
    addScore(ASTEROID_SIZES[a.tier].score);
    spawnExplosion(a.x, a.y, 8 + a.tier * 2, 70 + a.tier * 30, 500 + a.tier * 100);
    if (a.tier < ASTEROID_SIZES.length - 1) {
      const nextTier = a.tier + 1;
      for (let i = 0; i < 2; i++) {
        // Inherit some parent momentum so splits don't drift evenly outward.
        const spread = rand(0.6, 1.2);
        const ang = Math.atan2(a.vy, a.vx) + (i === 0 ? -1 : 1) * rand(0.4, 1.0);
        const sp =
          rand(ASTEROID_SIZES[nextTier].speedMin, ASTEROID_SIZES[nextTier].speedMax) * spread;
        asteroids.push(makeAsteroid(nextTier, a.x, a.y, Math.cos(ang) * sp, Math.sin(ang) * sp));
      }
    }
  }

  // ── Rendering ───────────────────────────────────────────────────────
  function render() {
    const dark = host.isDark();
    const hex = (v: string, opacity = 1) => {
      const n = Number.parseInt(v.slice(1), 16);
      return rgbColor((n >> 16) & 255, (n >> 8) & 255, n & 255, opacity);
    };
    const fg = hex("#e2e8f0");
    const dim = rgbColor(226, 232, 240, 0.55);
    const accent = hex("#a7f3d0");
    const ufoColor = hex("#fca5a5");
    const ufoBulletColor = hex("#fbbf24");
    const primitives: CanvasPrimitive[] = [
      { type: "rectangle", origin: [0, 0], size: [W, H], fill: hex(dark ? "#020617" : "#0b1220") },
    ];

    // Starfield.
    for (const s of stars) {
      primitives.push({
        type: "rectangle",
        origin: [s.x, s.y],
        size: [s.s, s.s],
        fill: { rgb: fg.rgb, opacity: fg.opacity * s.a },
      });
    }

    // Asteroids — draw with cross-edge wrap (4 ghosts) so a rock straddling
    // an edge stays whole instead of clipping.
    for (const a of asteroids)
      drawWrapped(a.x, a.y, a.r, (x, y) => drawAsteroid(primitives, a, x, y, fg));

    // Bullets.
    for (const b of bullets) {
      primitives.push({ type: "circle", center: [b.x, b.y], radius: 1.8, fill: fg });
    }

    // UFO bullets.
    for (const b of ufoBullets) {
      primitives.push({ type: "circle", center: [b.x, b.y], radius: 2.2, fill: ufoBulletColor });
    }

    // UFO.
    if (ufo) {
      const u = ufo;
      drawWrapped(u.x, u.y, u.r * 1.4, (x: number, y: number) =>
        drawUfo(primitives, u, x, y, ufoColor),
      );
    }

    // Ship.
    if (ship && phase !== "gameover" && phase !== "dying") {
      const sh = ship;
      const blink = sh.invulMs > 0 && Math.floor(sh.invulMs / 110) % 2 === 0;
      if (!blink) {
        drawWrapped(sh.x, sh.y, SHIP_RADIUS * 1.6, (x: number, y: number) =>
          drawShip(primitives, sh, x, y, accent, fg),
        );
      }
    }

    // Particles — short streaks in the direction of motion.
    for (const p of particles) {
      const t = p.ageMs / p.lifeMs;
      const sp = Math.hypot(p.vx, p.vy) || 1;
      const ux = p.vx / sp,
        uy = p.vy / sp;
      primitives.push({
        type: "line",
        from: [p.x, p.y],
        to: [p.x - ux * p.len, p.y - uy * p.len],
        color: { rgb: fg.rgb, opacity: fg.opacity * (1 - t) },
        width: 1,
      });
    }
    drawHud(primitives, fg, dim);

    // Overlays.
    if (phase === "paused" || phase === "gameover") {
      primitives.push({
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: rgbColor(2, 6, 23, 0.65),
      });
      if (phase === "paused") {
        primitives.push({
          type: "text",
          at: [W / 2, H / 2 - 8],
          text: "PAUSED",
          color: fg,
          size: 42,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [W / 2, H / 2 + 22],
          text: "Press P to resume",
          color: fg,
          size: 18,
          family: "display",
          align: "center",
          baseline: "middle",
        });
      } else {
        primitives.push({
          type: "text",
          at: [W / 2, H / 2 - 12],
          text: "GAME OVER",
          color: fg,
          size: 42,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [W / 2, H / 2 + 16],
          text: "Score: " + score,
          color: fg,
          size: 22,
          family: "display",
          align: "center",
          baseline: "middle",
        });
        primitives.push({
          type: "text",
          at: [W / 2, H / 2 + 42],
          text: "Press R to restart",
          color: fg,
          size: 16,
          family: "display",
          align: "center",
          baseline: "middle",
        });
      }
    }
    host.surface.scene(primitives, W, H);
  }

  // Run `draw(x, y)` once at (cx, cy) plus its 4 cardinal wrap-twins so
  // entities straddling an edge render whole on the opposite side.
  function drawWrapped(cx: number, cy: number, r: number, draw: (x: number, y: number) => void) {
    draw(cx, cy);
    if (cx - r < 0) draw(cx + W, cy);
    if (cx + r > W) draw(cx - W, cy);
    if (cy - r < 0) draw(cx, cy + H);
    if (cy + r > H) draw(cx, cy - H);
    if (cx - r < 0 && cy - r < 0) draw(cx + W, cy + H);
    if (cx + r > W && cy - r < 0) draw(cx - W, cy + H);
    if (cx - r < 0 && cy + r > H) draw(cx + W, cy - H);
    if (cx + r > W && cy + r > H) draw(cx - W, cy - H);
  }

  function drawAsteroid(
    primitives: CanvasPrimitive[],
    a: Rock,
    cx: number,
    cy: number,
    stroke: ReturnType<typeof rgbColor>,
  ) {
    const pts = a.shape;
    const commands: CanvasPathCommand[] = pts.map(([x, y], i) => {
      const px = cx + (x * a.r * Math.cos(a.rot) - y * a.r * Math.sin(a.rot));
      const py = cy + (x * a.r * Math.sin(a.rot) + y * a.r * Math.cos(a.rot));
      return {
        type: i === 0 ? ("move" as const) : ("line" as const),
        to: [px, py] as [number, number],
      };
    });
    commands.push({ type: "close" });
    primitives.push({ type: "path", commands, stroke, strokeWidth: 1.5 });
  }

  function drawShip(
    primitives: CanvasPrimitive[],
    s: Ship,
    cx: number,
    cy: number,
    thrustColor: ReturnType<typeof rgbColor>,
    stroke: ReturnType<typeof rgbColor>,
  ) {
    const r = SHIP_RADIUS;
    const transform = (x: number, y: number): [number, number] => [
      cx + x * Math.cos(s.angle) - y * Math.sin(s.angle),
      cy + x * Math.sin(s.angle) + y * Math.cos(s.angle),
    ];
    const points: [number, number][] = [
      [r, 0],
      [-r * 0.8, r * 0.7],
      [-r * 0.5, 0],
      [-r * 0.8, -r * 0.7],
    ].map(([x, y]) => transform(x, y));
    const shipCommands: CanvasPathCommand[] = points.map((p, i) => ({
      type: i === 0 ? "move" : "line",
      to: p,
    }));
    shipCommands.push({ type: "close" });
    primitives.push({
      type: "path",
      commands: shipCommands,
      stroke,
      strokeWidth: 1.5,
    });
    if (s.thrusting && Math.random() < 0.7) {
      const flame = [
        transform(-r * 0.5, r * 0.35),
        transform(-r * 1.2 - Math.random() * 4, 0),
        transform(-r * 0.5, -r * 0.35),
      ];
      primitives.push({
        type: "path",
        commands: [
          { type: "move", to: flame[0] },
          { type: "line", to: flame[1] },
          { type: "line", to: flame[2] },
        ],
        stroke: thrustColor,
      });
    }
  }

  function drawUfo(
    primitives: CanvasPrimitive[],
    u: Ufo,
    cx: number,
    cy: number,
    stroke: ReturnType<typeof rgbColor>,
  ) {
    const r = u.r;
    const path = (points: [number, number][]) => {
      const commands: CanvasPathCommand[] = points.map((p, i) => ({
        type: i === 0 ? "move" : "line",
        to: [cx + p[0], cy + p[1]],
      }));
      commands.push({ type: "close" });
      primitives.push({
        type: "path",
        commands,
        stroke,
        strokeWidth: 1.5,
      });
    };
    path([
      [-r, 0],
      [-r * 0.5, r * 0.45],
      [r * 0.5, r * 0.45],
      [r, 0],
    ]);
    primitives.push({
      type: "line",
      from: [cx - r, cy],
      to: [cx + r, cy],
      color: stroke,
      width: 1.5,
    });
    path([
      [-r * 0.55, 0],
      [-r * 0.3, -r * 0.45],
      [r * 0.3, -r * 0.45],
      [r * 0.55, 0],
    ]);
  }

  function drawHud(
    primitives: CanvasPrimitive[],
    fg: ReturnType<typeof rgbColor>,
    dim: ReturnType<typeof rgbColor>,
  ) {
    if (!host.isWindowed) {
      primitives.push({
        type: "text",
        at: [14, 10],
        text: String(score).padStart(5, "0"),
        color: fg,
        size: 26,
        family: "display",
        baseline: "top",
      });
      primitives.push({
        type: "text",
        at: [W - 14, 14],
        text: "LEVEL " + level,
        color: dim,
        size: 16,
        family: "display",
        align: "right",
        baseline: "top",
      });
      primitives.push({
        type: "text",
        at: [12, H - 18],
        text: "← →  rotate    ↑/W  thrust    SPACE  fire    SHIFT  hyperspace    P  pause",
        color: dim,
        size: 12,
        family: "display",
        baseline: "alphabetic",
      });
    }
  }

  // ── Input ───────────────────────────────────────────────────────────
  // The keyboard broker (host.registerKeyHandler) is keydown-only and
  // already focus-gated by yore-window — it pops our handler off the stack
  // when another window takes focus, so unfocused keypresses don't add
  // to `keys`. For releases (and panic-clear on blur), we attach our own
  // window-level keyup + blur listeners with host.onQuit cleanup.
  const HELD_KEYS = new Set([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "w",
    "W",
    "a",
    "A",
    "s",
    "S",
    "d",
    "D",
  ]);

  function onKey(k: KeySample) {
    if (k.kind !== "down") return false;
    if (k.key === "Escape") {
      host.requestQuit?.();
      return true;
    }
    if (k.key === "p" || k.key === "P") {
      if (phase === "play") phase = "paused";
      else if (phase === "paused") phase = "play";
      publishState();
      return true;
    }
    if (k.key === "r" || k.key === "R") {
      // R restarts only when meaningful — mid-game keypresses get
      // claimed by movement otherwise.
      if (phase === "gameover" || phase === "paused") {
        fullReset();
        return true;
      }
    }
    if (phase === "gameover") return false;
    if (k.key === " ") {
      fireBullet();
      return true;
    }
    if (k.key === "Shift") {
      hyperspace();
      return true;
    }
    if (HELD_KEYS.has(k.key)) {
      keys.add(k.key);
      return true;
    }
    return false;
  }

  // Releases (and panic-clear on blur) come through the window-scoped key/blur
  // seams — the broker (host.registerKeyHandler) is keydown-only and
  // focus-gated, so keyup must be observed at the window even if focus has
  // moved on by the time the key is released.
  const offKeyUp = onGlobalKeys((k) => {
    if (k.kind === "up") keys.delete(k.key);
  });
  const offBlur = onWindowBlur(() => {
    keys.clear();
  });
  host.onQuit(() => {
    offKeyUp();
    offBlur();
  });

  function loop(now: number) {
    if (destroyed) return;
    const dtMs = Math.min(now - lastT, 100);
    lastT = now;
    tick(dtMs);
    render();
    rafId = requestAnimationFrame(loop);
  }

  // ── Boot ────────────────────────────────────────────────────────────
  regenStars();
  fullReset();

  host.onResize(() => {
    W = host.getWidth();
    H = host.getHeight();
    regenStars();
    // Nudge entities inside the new bounds (wrap handles the rest next tick).
    if (ship) {
      ship.x = wrap(ship.x, W);
      ship.y = wrap(ship.y, H);
    }
    for (const a of asteroids) {
      a.x = wrap(a.x, W);
      a.y = wrap(a.y, H);
    }
  });
  host.registerKeyHandler("asteroids", onKey);

  lastT = performance.now();
  rafId = requestAnimationFrame(loop);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    restart() {
      fullReset();
    },
    togglePause() {
      if (phase === "gameover") {
        fullReset();
        return;
      }
      if (phase === "play") phase = "paused";
      else if (phase === "paused") phase = "play";
      publishState();
    },
  };
}
