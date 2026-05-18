// Chopper simulation. Pure data — no DOM, no canvas, no globals.
// createGame(opts) returns a game instance with a state snapshot that
// the renderer reads each frame. game.tick(dtMs) advances the sim;
// game.input(side, partial) merges partial input from a player.
//
// World layout (px):
//   x = 0 ........... 5000   (battlefield width)
//   y = 0 ........... 360    (sky 0..260, ground 260..360)
//
// Coordinate system:
//   +x = right (toward enemy base from player's perspective)
//   +y = down (toward ground)

export const WORLD_W = 5000;
export const WORLD_H = 360;
export const SKY_TOP = 0;
export const GROUND_LINE = 260;

export const PLAYER_BASE_X = 100;
export const ENEMY_BASE_X  = 4900;
export const BASE_WIDTH    = 200;
export const BASE_HP_MAX   = 1000;
export const LANDING_PAD_WIDTH = 60;

export const BUNKER_XS = [800, 1500, 2200, 3500, 4200];
export const SUPER_BUNKER_X = 2700;
export const BUNKER_HP_MAX  = 30;
export const SUPER_BUNKER_HP_MAX = 120;
export const BUNKER_CAPACITY = 5;
export const SUPER_BUNKER_CAPACITY = 20;

// AA turret positions per difficulty. Tutorial = 0 turrets.
export const TURRET_XS = {
  tutorial:   [],
  'armor-alley': [1100, 2400, 2900, 3800],
  'net-battle':  [950, 1700, 2400, 2900, 3300, 4100],
};

// Helicopter flight tuning.
// MAX_HELI_V* are in px / ms (so 240/1000 == 240 px/s).
// HELI_ACCEL is in px / ms² (so 600/1e6 == 600 px/s²).
const MAX_HELI_VX = 240 / 1000;
const MAX_HELI_VY = 180 / 1000;
const HELI_ACCEL  = 600 / 1_000_000;

// Machine gun tuning.
// BULLET_SPEED is in px / ms (so 600/1000 == 600 px/s).
const GUN_INTERVAL_MS = 80;
const BULLET_SPEED    = 600 / 1000;
const BULLET_RANGE    = 320;

// Bomb tuning.
// BOMB_GRAVITY is in px / ms² (so 600/1e6 == 600 px/s²).
const BOMB_GRAVITY         = 600 / 1_000_000;
const BOMB_DROP_COOLDOWN_MS = 220;

// Explosion lifetime in ms (ring expands + particles fly outward, fading out).
const EXPLOSION_TTL_MS = 280;

export function createGame({ difficulty = 'armor-alley' } = {}) {
  const state = {
    tick: 0,
    tMs: 0,
    difficulty,
    over: null,  // null | 'player' | 'enemy'
    bases: [
      { side: 'player', x: PLAYER_BASE_X, hp: BASE_HP_MAX },
      { side: 'enemy',  x: ENEMY_BASE_X,  hp: BASE_HP_MAX },
    ],
    bunkers: BUNKER_XS.map((x) => ({
      x, hp: BUNKER_HP_MAX, owner: 'neutral', capacity: BUNKER_CAPACITY, occupants: 0,
    })).concat([{
      x: SUPER_BUNKER_X, hp: SUPER_BUNKER_HP_MAX, owner: 'neutral',
      capacity: SUPER_BUNKER_CAPACITY, occupants: 0, super: true,
    }]),
    turrets: (TURRET_XS[difficulty] || []).map((x) => ({ x, hp: 20, alive: true })),
    units:    [],
    bullets:  [],
    bombs:    [],
    missiles: [],
    explosions: [],
    helicopters: [
      { side: 'player', x: PLAYER_BASE_X, y: GROUND_LINE - 64, vx: 0, vy: 0, facing: 1,
        hp: 25, alive: true, fuel: 1, ammo: { gun: 64, bomb: 4, missile: 2 } },
      { side: 'enemy',  x: ENEMY_BASE_X,  y: GROUND_LINE - 64, vx: 0, vy: 0, facing: -1,
        hp: 25, alive: true, fuel: 1, ammo: { gun: 64, bomb: 4, missile: 2 } },
    ],
    funds: { player: 24, enemy: 24 },
    alerts: [],
  };

  function tick(dtMs) {
    if (state.over) return;
    state.tick++;
    state.tMs += dtMs;
    integrateHelicopters(dtMs);
    maybeFireGun(dtMs);
    maybeDropBomb(dtMs);
    integrateBullets(dtMs);
    integrateBombs(dtMs);
    integrateExplosions(dtMs);
  }

  // Merge a partial input (e.g. { aimX, aimY, firing }) into the
  // helicopter for the matching side. The integrator reads the latest
  // values each frame, so callers can call this every frame or only
  // when something changes.
  function input(side, partial) {
    const heli = state.helicopters.find(h => h.side === side);
    if (!heli) return;
    heli._input = { ...(heli._input || {}), ...partial };
  }

  function integrateHelicopters(dtMs) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      if (!inp || inp.aimX == null) continue;
      const dx = inp.aimX - h.x;
      const dy = inp.aimY - h.y;
      // Accelerate toward target proportional to distance (capped at ±1),
      // then clamp to max speed and apply light drag.
      const accelX = Math.max(-1, Math.min(1, dx / 60));
      const accelY = Math.max(-1, Math.min(1, dy / 60));
      h.vx += accelX * HELI_ACCEL * dtMs * dtMs;
      h.vy += accelY * HELI_ACCEL * dtMs * dtMs;
      if (Math.abs(h.vx) > MAX_HELI_VX) h.vx = Math.sign(h.vx) * MAX_HELI_VX;
      if (Math.abs(h.vy) > MAX_HELI_VY) h.vy = Math.sign(h.vy) * MAX_HELI_VY;
      h.vx *= 0.985; h.vy *= 0.985;
      h.x += h.vx * dtMs;
      h.y += h.vy * dtMs;
      // World bounds + ground.
      if (h.x < 20) { h.x = 20; h.vx = 0; }
      if (h.x > WORLD_W - 20) { h.x = WORLD_W - 20; h.vx = 0; }
      if (h.y < 12) { h.y = 12; h.vy = 0; }
      if (h.y > GROUND_LINE - 12) { h.y = GROUND_LINE - 12; h.vy = 0; }
      // Facing follows horizontal velocity; ignore tiny jitter so a hover
      // doesn't flip the sprite.
      if (h.vx > 0.005) h.facing = 1;
      else if (h.vx < -0.005) h.facing = -1;
    }
  }

  function maybeFireGun(dtMs) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      h._gunCooldown = Math.max(0, (h._gunCooldown || 0) - dtMs);
      if (inp?.firing && h._gunCooldown === 0 && h.ammo.gun > 0) {
        const vx = h.facing * BULLET_SPEED;
        state.bullets.push({
          side: h.side, x: h.x + h.facing * 18, y: h.y, vx, vy: 0, travelled: 0,
        });
        h.ammo.gun--;
        h._gunCooldown = GUN_INTERVAL_MS;
      }
    }
  }

  function integrateBullets(dtMs) {
    for (const b of state.bullets) {
      b.x += b.vx * dtMs;
      b.y += b.vy * dtMs;
      b.travelled += Math.hypot(b.vx, b.vy) * dtMs;
    }
    state.bullets = state.bullets.filter(b =>
      b.travelled < BULLET_RANGE
      && b.x >= 0 && b.x <= WORLD_W
      && b.y >= 0 && b.y <= GROUND_LINE);
  }

  function maybeDropBomb(dtMs) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      h._bombCooldown = Math.max(0, (h._bombCooldown || 0) - dtMs);
      if (inp?.bombing && h._bombCooldown === 0 && h.ammo.bomb > 0) {
        state.bombs.push({
          side: h.side, x: h.x, y: h.y + 8,
          vx: h.vx * 0.5, vy: 0,
        });
        h.ammo.bomb--;
        h._bombCooldown = BOMB_DROP_COOLDOWN_MS;
      }
    }
  }

  function integrateBombs(dtMs) {
    const survivors = [];
    for (const b of state.bombs) {
      b.vy += BOMB_GRAVITY * dtMs;
      b.x += b.vx * dtMs;
      b.y += b.vy * dtMs;
      if (b.y >= GROUND_LINE) {
        spawnExplosion(b.x, GROUND_LINE - 2, 20);
      } else {
        survivors.push(b);
      }
    }
    state.bombs = survivors;
  }

  function spawnExplosion(x, y, r) {
    state.explosions.push({ x, y, r, t: 0 });
  }

  function integrateExplosions(dtMs) {
    for (const e of state.explosions) e.t += dtMs;
    state.explosions = state.explosions.filter(e => e.t < EXPLOSION_TTL_MS);
  }

  return { state, tick, input };
}
