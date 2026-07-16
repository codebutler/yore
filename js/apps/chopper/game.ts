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

import { UNITS } from "./units.ts";

type UnitKind = keyof typeof UNITS;
type UnitDef = (typeof UNITS)[UnitKind];

// Look up a unit definition by its (runtime-validated) kind string. Returns
// undefined for an unknown kind — callers guard before use.
function unitDef(kind: string): UnitDef | undefined {
  return (UNITS as Record<string, UnitDef>)[kind];
}

export interface Ammo {
  gun: number;
  bomb: number;
  missile: number;
}

export interface HeliInput {
  aimX?: number;
  aimY?: number;
  firing?: boolean;
  bombing?: boolean;
}

export interface Helicopter {
  side: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
  hp: number;
  alive: boolean;
  fuel: number;
  ammo: Ammo;
  _input?: HeliInput;
  _gunCooldown?: number;
  _bombCooldown?: number;
  _rebuildAt?: number | null;
}

export interface Base {
  side: string;
  x: number;
  hp: number;
}

export interface Bunker {
  x: number;
  hp: number;
  owner: string;
  capacity: number;
  occupants: number;
  super: boolean;
}

export interface Turret {
  x: number;
  hp: number;
  alive: boolean;
  _target?: Helicopter | null;
  _targetX?: number | null;
  _targetY?: number | null;
  _cooldown?: number;
}

export interface Unit {
  side: string;
  kind: string;
  x: number;
  hp: number;
  _fireCooldown?: number;
  _captureProgress?: number;
}

export interface Bullet {
  side: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  travelled: number;
  damage?: number;
}

export interface Bomb {
  side: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface MissileTarget {
  x: number;
  y?: number;
  hp?: number;
  alive?: boolean;
}

export interface Missile {
  side: string;
  x: number;
  y: number;
  angle: number;
  target: MissileTarget;
  t: number;
}

export interface Explosion {
  x: number;
  y: number;
  r: number;
  t: number;
}

export interface Parachute {
  side: string;
  x: number;
  y: number;
  vx: number;
  alive: boolean;
  _heliRef: Helicopter;
}

export interface GameState {
  tick: number;
  tMs: number;
  difficulty: string;
  over: string | null;
  bases: Base[];
  bunkers: Bunker[];
  turrets: Turret[];
  units: Unit[];
  bullets: Bullet[];
  bombs: Bomb[];
  missiles: Missile[];
  explosions: Explosion[];
  parachutes: Parachute[];
  helicopters: Helicopter[];
  funds: Record<string, number>;
  alerts: string[];
  sfx: string[];
  hostRematchVote: boolean;
  joinerRematchVote: boolean;
}

export const WORLD_W = 5000;
export const WORLD_H = 360;
export const SKY_TOP = 0;
export const GROUND_LINE = 260;

export const PLAYER_BASE_X = 100;
export const ENEMY_BASE_X = 4900;
export const BASE_WIDTH = 200;
export const BASE_HP_MAX = 1000;
export const LANDING_PAD_WIDTH = 60;

export const BUNKER_XS = [800, 1500, 2200, 3500, 4200];
export const SUPER_BUNKER_X = 2700;
export const BUNKER_HP_MAX = 30;
export const SUPER_BUNKER_HP_MAX = 120;
export const BUNKER_CAPACITY = 5;
export const SUPER_BUNKER_CAPACITY = 20;

// AA turret positions per difficulty. Tutorial = 0 turrets.
export const TURRET_XS: Record<string, number[]> = {
  tutorial: [],
  "armor-alley": [1100, 2400, 2900, 3800],
  "net-battle": [950, 1700, 2400, 2900, 3300, 4100],
};

// AA turret tuning.
export const TURRET_HP_MAX = 20;
const TURRET_RANGE = 220;
const TURRET_COOLDOWN_MS = 350;

// Smart-missile tuning.
// MISSILE_SPEED in px/ms; MISSILE_TURN in rad/ms.
const MISSILE_SPEED = 320 / 1000;
const MISSILE_TURN = 0.005;
const MISSILE_LOCK_RANGE = 1200;
const MISSILE_LIFETIME = 4000;

// Helicopter flight tuning.
// MAX_HELI_V* are in px / ms (so 240/1000 == 240 px/s).
// HELI_ACCEL is in px / ms² (so 600/1e6 == 600 px/s²).
const MAX_HELI_VX = 240 / 1000;
const MAX_HELI_VY = 180 / 1000;
const HELI_ACCEL = 600 / 1_000_000;

// Machine gun tuning.
// BULLET_SPEED is in px / ms (so 600/1000 == 600 px/s).
const GUN_INTERVAL_MS = 80;
const BULLET_SPEED = 600 / 1000;
const BULLET_RANGE = 320;

// Bomb tuning.
// BOMB_GRAVITY is in px / ms² (so 600/1e6 == 600 px/s²).
const BOMB_GRAVITY = 600 / 1_000_000;
const BOMB_DROP_COOLDOWN_MS = 220;

// Fuel + refuel tuning.
// Fuel is normalized 0..1; FUEL_DURATION_MS is how long a full tank
// lasts when airborne. Landing pad refuels + rearms + repairs over
// REFUEL_TIME_MS.
const FUEL_DURATION_MS = 60_000;
const REFUEL_TIME_MS = 4000;
const FUEL_MAX = 1;

// Parachute + heli respawn tuning.
// PARACHUTE_FALL in px/ms. After a landing (alive) or mid-air death
// (KIA), the chopper rebuilds at the base — KIA takes longer.
const PARACHUTE_FALL = 30 / 1000;
const REBUILD_DELAY_NORMAL = 5000;
const REBUILD_DELAY_KILLED = 12000;

// Explosion lifetime in ms (ring expands + particles fly outward, fading out).
const EXPLOSION_TTL_MS = 280;

// Passive funds income: every FUND_INCOME_INTERVAL_MS each side gains +1.
// Kept module-level so a fresh createGame() inherits the running
// cooldown, which is fine for a single-session app.
const FUND_INCOME_INTERVAL_MS = 4000;
let _incomeCooldown = FUND_INCOME_INTERVAL_MS;

// Starting funds per difficulty. Tutorial gets a head start; net-battle
// starts lean so the early game depends on the auto-spawn convoy.
const STARTING_FUNDS: Record<string, number> = {
  tutorial: 50,
  "armor-alley": 32,
  "net-battle": 20,
};

// Engineer bunker-capture timer.
const CAPTURE_TIME_MS = 8000;

// ── Multiplayer snapshot ─────────────────────────────────────────────────
//
// serialize(state) → minimal POJO the host broadcasts at 20 Hz. We quantize
// positions and HP to integers, keep velocities at 2 decimals, and strip
// every underscore-prefixed private field (cooldowns, _input, _heliRef,
// _target, etc.) so the snapshot stays small and free of circular refs.
//
// hydrate(snap) reshapes the snapshot into a state-shaped object the
// renderer can read. The only thing the renderer needs that gets dropped
// in serialize is turret._target (used to rotate the barrel) — we rebuild
// a stub from t._targetX / t._targetY.

export interface SerializedState {
  tick: number;
  tMs: number;
  over: string | null;
  hostRematchVote: boolean;
  joinerRematchVote: boolean;
  difficulty: string;
  funds: Record<string, number>;
  bases: { side: string; x: number; hp: number }[];
  bunkers: {
    x: number;
    hp: number;
    owner: string;
    capacity: number;
    occupants: number;
    super: boolean;
  }[];
  turrets: {
    x: number;
    hp: number;
    alive: boolean;
    _targetX: number | null;
    _targetY: number | null;
    _target?: { x: number; y: number | null };
  }[];
  units: { side: string; kind: string; x: number; hp: number }[];
  helicopters: {
    side: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    facing: number;
    hp: number;
    alive: boolean;
    fuel: number;
    ammo: Ammo;
  }[];
  bullets: { side: string; x: number; y: number }[];
  bombs: { x: number; y: number }[];
  missiles: { side: string; x: number; y: number; angle: number }[];
  parachutes: { side: string; x: number; y: number; alive: boolean }[];
  explosions: { x: number; y: number; r: number; t: number }[];
  alerts: string[];
  sfx: string[];
}

export function serialize(state: GameState): SerializedState {
  const stripUnit = (u: Unit) => ({ side: u.side, kind: u.kind, x: u.x | 0, hp: u.hp | 0 });
  const stripHeli = (h: Helicopter) => ({
    side: h.side,
    x: h.x | 0,
    y: h.y | 0,
    vx: +h.vx.toFixed(2),
    vy: +h.vy.toFixed(2),
    facing: h.facing,
    hp: h.hp | 0,
    alive: h.alive,
    fuel: +h.fuel.toFixed(2),
    ammo: { gun: h.ammo.gun | 0, bomb: h.ammo.bomb | 0, missile: h.ammo.missile | 0 },
  });
  return {
    tick: state.tick,
    tMs: state.tMs | 0,
    over: state.over,
    // Rematch votes ride along on every host snapshot so the joiner
    // sees them land within one frame. Joiner→host vote arrives via
    // the input channel (sendInput({ rematch: true })) and is stored
    // on the host's state in index.js, then echoed back on the next
    // snapshot via this field.
    hostRematchVote: !!state.hostRematchVote,
    joinerRematchVote: !!state.joinerRematchVote,
    difficulty: state.difficulty,
    funds: { ...state.funds },
    bases: state.bases.map((b: { side: any; x: any; hp: number }) => ({
      side: b.side,
      x: b.x,
      hp: b.hp | 0,
    })),
    bunkers: state.bunkers.map(
      (b: { x: any; hp: number; owner: any; capacity: any; occupants: any; super: any }) => ({
        x: b.x,
        hp: b.hp | 0,
        owner: b.owner,
        capacity: b.capacity,
        occupants: b.occupants,
        super: !!b.super,
      }),
    ),
    turrets: state.turrets.map((t: Turret) => ({
      x: t.x,
      hp: t.hp | 0,
      alive: t.alive,
      _targetX: t._target ? t._target.x | 0 : null,
      _targetY: t._target ? t._target.y | 0 : null,
    })),
    units: state.units.map(stripUnit),
    helicopters: state.helicopters.map(stripHeli),
    bullets: state.bullets.map((b: { side: any; x: number; y: number }) => ({
      side: b.side,
      x: b.x | 0,
      y: b.y | 0,
    })),
    bombs: state.bombs.map((b: { x: number; y: number }) => ({ x: b.x | 0, y: b.y | 0 })),
    missiles: state.missiles.map((m: { side: any; x: number; y: number; angle: number }) => ({
      side: m.side,
      x: m.x | 0,
      y: m.y | 0,
      angle: +m.angle.toFixed(2),
    })),
    parachutes: (state.parachutes || []).map(
      (p: { side: any; x: number; y: number; alive: any }) => ({
        side: p.side,
        x: p.x | 0,
        y: p.y | 0,
        alive: p.alive,
      }),
    ),
    explosions: state.explosions.map((e: { x: number; y: number; r: any; t: number }) => ({
      x: e.x | 0,
      y: e.y | 0,
      r: e.r,
      t: e.t | 0,
    })),
    alerts: state.alerts.slice(),
    sfx: state.sfx.slice(),
  };
}

export function hydrate(snapshot: SerializedState): SerializedState {
  // Rebuild stub _target objects on turrets so render.js's barrel-rotation
  // code can read t._target.{x,y} on the joiner side. (No _target = barrel
  // points straight up by default.)
  for (const t of snapshot.turrets) {
    if (t._targetX != null) t._target = { x: t._targetX, y: t._targetY };
  }
  return snapshot;
}

// Enemy-spawn alert strings — pushed into state.alerts when an enemy
// ground unit of the matching kind appears. Player-side spawns stay
// silent (the order panel is the player's UI feedback).
const ALERT_FOR_ENEMY: Record<string, string> = {
  tank: "Tank coming up",
  "missile-launcher": "Missile launcher coming up",
  "missile-van": "Van coming up",
  engineer: "Engineer coming up",
};

export function createGame({ difficulty = "armor-alley" } = {}) {
  const state: GameState = {
    tick: 0,
    tMs: 0,
    difficulty,
    over: null, // null | 'player' | 'enemy'
    bases: [
      { side: "player", x: PLAYER_BASE_X, hp: BASE_HP_MAX },
      { side: "enemy", x: ENEMY_BASE_X, hp: BASE_HP_MAX },
    ],
    bunkers: BUNKER_XS.map((x) => ({
      x,
      hp: BUNKER_HP_MAX,
      owner: "neutral",
      capacity: BUNKER_CAPACITY,
      occupants: 0,
      super: false,
    })).concat([
      {
        x: SUPER_BUNKER_X,
        hp: SUPER_BUNKER_HP_MAX,
        owner: "neutral",
        capacity: SUPER_BUNKER_CAPACITY,
        occupants: 0,
        super: true,
      },
    ]),
    turrets: (TURRET_XS[difficulty] || []).map((x: any) => ({ x, hp: TURRET_HP_MAX, alive: true })),
    units: [],
    bullets: [],
    bombs: [],
    missiles: [],
    explosions: [],
    parachutes: [],
    // Tutorial difficulty: no enemy helicopter so the player can fly +
    // shoot ground targets unmolested. Other difficulties seed both
    // sides; ai.js drives the enemy chopper.
    helicopters:
      difficulty === "tutorial"
        ? [
            {
              side: "player",
              x: PLAYER_BASE_X,
              y: GROUND_LINE - 64,
              vx: 0,
              vy: 0,
              facing: 1,
              hp: 25,
              alive: true,
              fuel: 1,
              ammo: { gun: 64, bomb: 4, missile: 2 },
            },
          ]
        : [
            {
              side: "player",
              x: PLAYER_BASE_X,
              y: GROUND_LINE - 64,
              vx: 0,
              vy: 0,
              facing: 1,
              hp: 25,
              alive: true,
              fuel: 1,
              ammo: { gun: 64, bomb: 4, missile: 2 },
            },
            {
              side: "enemy",
              x: ENEMY_BASE_X,
              y: GROUND_LINE - 64,
              vx: 0,
              vy: 0,
              facing: -1,
              hp: 25,
              alive: true,
              fuel: 1,
              ammo: { gun: 64, bomb: 4, missile: 2 },
            },
          ],
    funds: {
      player: STARTING_FUNDS[difficulty] ?? 32,
      enemy: STARTING_FUNDS[difficulty] ?? 32,
    },
    alerts: [],
    // One-shot sound effect queue. Drained by the host each frame —
    // each entry is the name of a function on the sound module
    // (e.g. 'gun', 'bomb', 'explosion').
    sfx: [],
    // Rematch vote tracking (Net Battle game-over screen). Both flags
    // live on the host's state; the host echoes them on every snapshot
    // so the joiner can render the right vote state for both players.
    hostRematchVote: false,
    joinerRematchVote: false,
  };

  // Push a one-shot sound name into the per-frame queue. Helper exists
  // so the call sites read tersely; the queue is plain state because
  // the simulation is host-agnostic (no DOM / Web Audio imports here).
  function pushSound(kind: string) {
    state.sfx.push(kind);
  }

  function tick(dtMs: number) {
    if (state.over) return;
    state.tick++;
    state.tMs += dtMs;
    integrateHelicopters(dtMs);
    integrateFuel(dtMs);
    maybeFireGun(dtMs);
    maybeDropBomb(dtMs);
    integrateUnits(dtMs);
    integrateBunkerCapture(dtMs);
    integrateBunkerOccupancy();
    integrateTurrets(dtMs);
    integrateBullets(dtMs);
    integrateBombs(dtMs);
    integrateMissiles(dtMs);
    integrateExplosions(dtMs);
    integrateParachutes(dtMs);
    integrateHelicopterRebuild();
    integrateIncome(dtMs);
    // Win/lose detection — once a base hits 0 HP, the game is over.
    // Base destruction pays out a +20 victory bonus to the winning side.
    if (!state.over) {
      const enemyBase = state.bases.find((b) => b.side === "enemy");
      if (enemyBase && enemyBase.hp <= 0) {
        state.over = "player";
        awardKill("player", 20);
      }
      const myBase = state.bases.find((b) => b.side === "player");
      if (myBase && myBase.hp <= 0) {
        state.over = "enemy";
        awardKill("enemy", 20);
      }
      if (state.over) {
        state.alerts.push(state.over === "player" ? "Victory" : "Defeat");
      }
    }
  }

  // Passive income tick — each side gains +1 funds every
  // FUND_INCOME_INTERVAL_MS regardless of who's winning. The auto-spawn
  // convoy is "free"; funds let the player order extra units on top.
  function integrateIncome(dtMs: number) {
    _incomeCooldown -= dtMs;
    if (_incomeCooldown <= 0) {
      _incomeCooldown = FUND_INCOME_INTERVAL_MS;
      state.funds.player++;
      state.funds.enemy++;
    }
  }

  // Credit `side` with `amount` funds. No-op if the side isn't tracked
  // (defensive guard in case state.funds is ever swapped out).
  function awardKill(side: string, amount: number) {
    if (state.funds[side] != null) state.funds[side] += amount;
  }

  // Merge a partial input (e.g. { aimX, aimY, firing }) into the
  // helicopter for the matching side. The integrator reads the latest
  // values each frame, so callers can call this every frame or only
  // when something changes.
  function input(side: string, partial: HeliInput) {
    const heli = state.helicopters.find((h) => h.side === side);
    if (!heli) return;
    heli._input = { ...heli._input, ...partial };
  }

  function integrateHelicopters(dtMs: number) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      if (!inp || inp.aimX == null || inp.aimY == null) continue;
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
      h.vx *= 0.985;
      h.vy *= 0.985;
      h.x += h.vx * dtMs;
      h.y += h.vy * dtMs;
      // World bounds + ground.
      if (h.x < 20) {
        h.x = 20;
        h.vx = 0;
      }
      if (h.x > WORLD_W - 20) {
        h.x = WORLD_W - 20;
        h.vx = 0;
      }
      if (h.y < 12) {
        h.y = 12;
        h.vy = 0;
      }
      if (h.y > GROUND_LINE - 12) {
        h.y = GROUND_LINE - 12;
        h.vy = 0;
      }
      // Facing follows horizontal velocity; ignore tiny jitter so a hover
      // doesn't flip the sprite.
      if (h.vx > 0.005) h.facing = 1;
      else if (h.vx < -0.005) h.facing = -1;
    }
  }

  // Fuel + landing-pad refuel/rearm/repair. Airborne helicopters drain
  // fuel over FUEL_DURATION_MS; a chopper hovering low + slow over its
  // own base's landing pad regains fuel, ammo, and HP over REFUEL_TIME_MS.
  // Empty tank == crash (hp set to 0; cullDead handles the explosion).
  function integrateFuel(dtMs: number) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const base = state.bases.find((b) => b.side === h.side);
      const landed = isLandedOnPad(h, base);
      if (landed) {
        h.fuel = Math.min(FUEL_MAX, h.fuel + dtMs / REFUEL_TIME_MS);
        h.ammo.gun = Math.min(64, h.ammo.gun + (dtMs / REFUEL_TIME_MS) * 64);
        h.ammo.bomb = Math.min(4, h.ammo.bomb + (dtMs / REFUEL_TIME_MS) * 4);
        h.ammo.missile = Math.min(2, h.ammo.missile + (dtMs / REFUEL_TIME_MS) * 2);
        h.hp = Math.min(25, h.hp + (dtMs / REFUEL_TIME_MS) * 25);
      } else {
        h.fuel = Math.max(0, h.fuel - dtMs / FUEL_DURATION_MS);
      }
      if (h.fuel <= 0 && h.alive) {
        h.hp = 0; // out of fuel = crash
      }
    }
  }

  // Landed-on-pad check used by integrateFuel. Hovers within the pad
  // window at the pad-top y position, moving slowly vertically.
  function isLandedOnPad(h: Helicopter, base: Base | undefined) {
    if (!base) return false;
    const padY = GROUND_LINE - 60 - 4;
    const onPad =
      Math.abs(h.x - base.x) < LANDING_PAD_WIDTH / 2 && h.y >= padY - 8 && h.y <= padY + 6;
    return onPad && Math.abs(h.vy) < 0.05;
  }

  function maybeFireGun(dtMs: number) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      h._gunCooldown = Math.max(0, (h._gunCooldown || 0) - dtMs);
      if (inp?.firing && h._gunCooldown === 0 && h.ammo.gun > 0) {
        const vx = h.facing * BULLET_SPEED;
        state.bullets.push({
          side: h.side,
          x: h.x + h.facing * 18,
          y: h.y,
          vx,
          vy: 0,
          travelled: 0,
        });
        h.ammo.gun--;
        h._gunCooldown = GUN_INTERVAL_MS;
        if (h.side === "player") pushSound("gun");
      }
    }
  }

  function integrateBullets(dtMs: number) {
    const survivors: Bullet[] = [];
    for (const b of state.bullets) {
      b.x += b.vx * dtMs;
      b.y += b.vy * dtMs;
      b.travelled += Math.abs(b.vx) * dtMs;
      if (b.x < 0 || b.x > WORLD_W || b.y < 0 || b.y > GROUND_LINE) continue;
      // Heli machine-gun bullets have no .damage and a short range;
      // unit weapons set .damage and travel further.
      if (b.travelled > BULLET_RANGE && !b.damage) continue;
      if (b.travelled > 1200 && b.damage) continue;
      if (tryHit(b)) continue;
      survivors.push(b);
    }
    state.bullets = survivors;
    cullDead();
  }

  // Check whether a bullet hits something this frame. Returns true if
  // so (caller drops the bullet). Order: units → bunkers → bases →
  // helicopters. Turrets are added in Task 14.
  function tryHit(b: Bullet) {
    const damage = b.damage || 1;
    // Units
    for (const u of state.units) {
      if (u.side === b.side) continue;
      if (Math.abs(u.x - b.x) < 10 && b.y > GROUND_LINE - 16) {
        u.hp -= damage;
        return true;
      }
    }
    // Bunkers — captured/neutralized at 0 HP, not destroyed.
    for (const bunker of state.bunkers) {
      if (bunker.owner === b.side) continue;
      const w = bunker.super ? 80 : 40;
      if (Math.abs(bunker.x - b.x) < w / 2 && b.y > GROUND_LINE - 36) {
        bunker.hp -= damage;
        if (bunker.hp <= 0) {
          bunker.hp = bunker.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
          bunker.owner = "neutral";
          bunker.occupants = 0;
        }
        return true;
      }
    }
    // Turrets — neutralized at 0 HP, explode on death.
    for (const t of state.turrets) {
      if (!t.alive) continue;
      if (Math.abs(t.x - b.x) < 8 && b.y > GROUND_LINE - 20) {
        t.hp -= damage;
        return true;
      }
    }
    // Bases
    for (const base of state.bases) {
      if (base.side === b.side) continue;
      if (Math.abs(base.x - b.x) < BASE_WIDTH / 2 && b.y > GROUND_LINE - 60) {
        base.hp = Math.max(0, base.hp - damage);
        return true;
      }
    }
    // Helicopters
    for (const h of state.helicopters) {
      if (h.side === b.side || !h.alive) continue;
      if (Math.abs(h.x - b.x) < 18 && Math.abs(h.y - b.y) < 9) {
        h.hp -= damage;
        return true;
      }
    }
    return false;
  }

  // Filter dead units out of state.units; mark dead helicopters with
  // an explosion. Choppers keep their slot in state.helicopters so
  // respawn logic (Task 17) can restore them.
  // Each unit kill pays the opposing side +1; each heli kill pays +5.
  // The transition gate (alive && hp <= 0) makes the heli bonus fire
  // exactly once per death.
  function cullDead() {
    const dead = state.units.filter((u) => u.hp <= 0);
    for (const d of dead) awardKill(d.side === "player" ? "enemy" : "player", 1);
    state.units = state.units.filter((u) => u.hp > 0);
    for (const h of state.helicopters) {
      if (h.alive && h.hp <= 0) {
        awardKill(h.side === "player" ? "enemy" : "player", 5);
        h.alive = false;
        spawnExplosion(h.x, h.y, 30);
        // Pilot bails out — parachute drifts down from the death point.
        // The _heliRef back-link lets the parachute schedule rebuild on
        // the right chopper. (Task 27 serializer skips _-prefixed fields,
        // so this circular ref doesn't break multiplayer snapshots.)
        state.parachutes.push({
          side: h.side,
          x: h.x,
          y: h.y,
          vx: h.vx * 0.5,
          alive: true,
          _heliRef: h,
        });
      }
    }
  }

  function spawnUnit(side: string, kind: string): Unit | null {
    const def = unitDef(kind);
    if (!def) return null;
    const x =
      side === "player" ? PLAYER_BASE_X + BASE_WIDTH / 2 + 8 : ENEMY_BASE_X - BASE_WIDTH / 2 - 8;
    const u: Unit = { side, kind, x, hp: def.hp, _fireCooldown: 0, _captureProgress: 0 };
    state.units.push(u);
    if (side === "enemy" && ALERT_FOR_ENEMY[kind]) {
      state.alerts.push(ALERT_FOR_ENEMY[kind]);
    }
    return u;
  }

  function integrateUnits(dtMs: number) {
    const dir = (u: Unit) => (u.side === "player" ? 1 : -1);
    for (const u of state.units) {
      // Kind is always a valid UNITS key — spawnUnit only ever pushes a
      // unit after unitDef(kind) resolved.
      const def = unitDef(u.kind)!;
      // Find the nearest enemy in front (for stop-on-contact)
      const nearestEnemy = findNearestEnemy(u);
      const stopRange = def.weapon ? def.weapon.range * 0.9 : 18;
      const advance = !nearestEnemy || Math.abs(nearestEnemy.x - u.x) > stopRange;
      if (advance) u.x += dir(u) * def.speed * dtMs;

      // Weapon
      if (def.weapon && nearestEnemy) {
        u._fireCooldown = Math.max(0, (u._fireCooldown || 0) - dtMs);
        const dist = Math.abs(nearestEnemy.x - u.x);
        if (u._fireCooldown === 0 && dist <= def.weapon.range) {
          u._fireCooldown = def.weapon.cooldown;
          fireUnitWeapon(u, nearestEnemy, def.weapon);
        }
      }
    }
  }

  function findNearestEnemy(u: Unit): Unit | null {
    let best: Unit | null = null,
      bestD = Infinity;
    for (const o of state.units) {
      if (o.side === u.side) continue;
      const d = Math.abs(o.x - u.x);
      if (d < bestD) {
        best = o;
        bestD = d;
      }
    }
    return best;
  }

  function fireUnitWeapon(u: Unit, target: Unit, weapon: { damage: number }) {
    // Spawn a bullet that travels horizontally toward the target.
    const dir = target.x > u.x ? 1 : -1;
    state.bullets.push({
      side: u.side,
      x: u.x + dir * 8,
      y: GROUND_LINE - 8,
      vx: dir * (700 / 1000),
      vy: 0,
      travelled: 0,
      damage: weapon.damage,
    });
  }

  function integrateBunkerCapture(dtMs: number) {
    for (const u of state.units) {
      if (u.kind !== "engineer") continue;
      const bunker = state.bunkers.find((b) => Math.abs(b.x - u.x) < 24);
      if (!bunker) {
        u._captureProgress = 0;
        continue;
      }
      if (bunker.owner === u.side) continue; // already friendly
      u._captureProgress = (u._captureProgress || 0) + dtMs;
      if (u._captureProgress >= CAPTURE_TIME_MS) {
        bunker.owner = u.side;
        bunker.occupants = 0;
        u._captureProgress = 0;
        awardKill(u.side, 5);
        // Alerts are written from the PLAYER's perspective: a player
        // engineer flip == "Bunker captured"; an enemy engineer flip ==
        // "Bunker lost" (it just became hostile to us).
        state.alerts.push(u.side === "player" ? "Bunker captured" : "Bunker lost");
        if (u.side === "player") pushSound("engineerClaim");
      }
    }
  }

  // Infantry auto-enters friendly bunkers
  function integrateBunkerOccupancy() {
    for (const u of state.units) {
      if (u.kind !== "infantry") continue;
      const bunker = state.bunkers.find((b) => Math.abs(b.x - u.x) < 12);
      if (bunker && bunker.owner === u.side && bunker.occupants < bunker.capacity) {
        bunker.occupants++;
        u.hp = 0; // consumed into the bunker
      }
    }
  }

  // AA turrets: target the player chopper in range, fire heat-seeking
  // pellets on cooldown. Single-player only — multiplayer rebalance lands
  // in Task 28+.
  function integrateTurrets(dtMs: number) {
    for (const t of state.turrets) {
      if (!t.alive) continue;
      if (t.hp <= 0) {
        t.alive = false;
        spawnExplosion(t.x, GROUND_LINE - 6, 24);
        continue;
      }
      // Target: nearest player helicopter in range. (Turrets are enemy-
      // aligned in single-player; skip enemy choppers entirely.)
      let best: Helicopter | null = null,
        bestD = Infinity;
      for (const h of state.helicopters) {
        if (!h.alive || h.side === "enemy") continue;
        const dx = h.x - t.x;
        const dy = h.y - (GROUND_LINE - 12);
        const d = Math.hypot(dx, dy);
        if (d <= TURRET_RANGE && d < bestD) {
          best = h;
          bestD = d;
        }
      }
      t._target = best;
      t._cooldown = Math.max(0, (t._cooldown || 0) - dtMs);
      if (best && t._cooldown === 0) {
        const dx = best.x - t.x;
        const dy = best.y - (GROUND_LINE - 12);
        const len = Math.hypot(dx, dy) || 1;
        const speed = 500 / 1000;
        state.bullets.push({
          side: "enemy",
          x: t.x,
          y: GROUND_LINE - 12,
          vx: (dx / len) * speed,
          vy: (dy / len) * speed,
          travelled: 0,
          damage: 2,
        });
        t._cooldown = TURRET_COOLDOWN_MS;
      }
    }
  }

  function maybeDropBomb(dtMs: number) {
    for (const h of state.helicopters) {
      if (!h.alive) continue;
      const inp = h._input;
      h._bombCooldown = Math.max(0, (h._bombCooldown || 0) - dtMs);
      if (inp?.bombing && h._bombCooldown === 0 && h.ammo.bomb > 0) {
        state.bombs.push({
          side: h.side,
          x: h.x,
          y: h.y + 8,
          vx: h.vx * 0.5,
          vy: 0,
        });
        h.ammo.bomb--;
        h._bombCooldown = BOMB_DROP_COOLDOWN_MS;
        if (h.side === "player") pushSound("bomb");
      }
    }
  }

  function integrateBombs(dtMs: number) {
    const survivors: Bomb[] = [];
    for (const b of state.bombs) {
      b.vy += BOMB_GRAVITY * dtMs;
      b.x += b.vx * dtMs;
      b.y += b.vy * dtMs;
      if (b.y >= GROUND_LINE || bombHitsThing(b)) {
        spawnExplosion(b.x, Math.min(b.y, GROUND_LINE - 2), 28);
        applyExplosionDamage(b.x, b.y, b.side, 25, 22);
      } else {
        survivors.push(b);
      }
    }
    state.bombs = survivors;
    cullDead();
  }

  // Detect mid-air direct hits on things below the bomb (units for
  // now; Task 14 adds turrets). The ground impact is handled by the
  // y >= GROUND_LINE check in integrateBombs.
  function bombHitsThing(b: Bomb) {
    for (const u of state.units) {
      if (Math.abs(u.x - b.x) < 8 && b.y > GROUND_LINE - 16) return true;
    }
    return false;
  }

  // Binary AOE damage — full damage to anything within `radius` of
  // the explosion center; nothing outside. (No falloff yet.)
  function applyExplosionDamage(
    x: number,
    y: number,
    fromSide: string,
    damage: number,
    radius: number,
  ) {
    for (const u of state.units) {
      if (u.side === fromSide) continue;
      if (Math.hypot(u.x - x, GROUND_LINE - 8 - y) < radius) u.hp -= damage;
    }
    for (const bunker of state.bunkers) {
      if (bunker.owner === fromSide) continue;
      if (Math.abs(bunker.x - x) < radius && y > GROUND_LINE - 50) {
        bunker.hp -= damage;
        if (bunker.hp <= 0) {
          bunker.hp = bunker.super ? SUPER_BUNKER_HP_MAX : BUNKER_HP_MAX;
          bunker.owner = "neutral";
          bunker.occupants = 0;
        }
      }
    }
    for (const t of state.turrets) {
      if (!t.alive) continue;
      if (Math.abs(t.x - x) < radius && y > GROUND_LINE - 30) t.hp -= damage;
    }
    for (const base of state.bases) {
      if (base.side === fromSide) continue;
      if (Math.abs(base.x - x) < BASE_WIDTH / 2 + 20 && y > GROUND_LINE - 80) {
        base.hp = Math.max(0, base.hp - damage);
        pushSound("baseHit");
      }
    }
  }

  // Smart missile: M key. Fires from the active helicopter of `side`
  // toward the nearest opposing helicopter or unit within
  // MISSILE_LOCK_RANGE. No-op when out of ammo or with no lockable
  // target (ammo is preserved for a viable shot).
  function launchSmartMissile(side: string) {
    const h = state.helicopters.find((x) => x.side === side && x.alive);
    if (!h || h.ammo.missile <= 0) return;
    const enemies: { x: number; y: number; ref: Helicopter | Unit; kind: string }[] = [
      ...state.helicopters
        .filter((x) => x.side !== side && x.alive)
        .map((x) => ({ x: x.x, y: x.y, ref: x, kind: "heli" })),
      ...state.units
        .filter((u) => u.side !== side)
        .map((u) => ({ x: u.x, y: GROUND_LINE - 8, ref: u, kind: "unit" })),
    ];
    let best: { x: number; y: number; ref: Helicopter | Unit; kind: string } | null = null,
      bestD = MISSILE_LOCK_RANGE;
    for (const e of enemies) {
      const d = Math.hypot(e.x - h.x, e.y - h.y);
      if (d < bestD) {
        best = e;
        bestD = d;
      }
    }
    if (!best) return;
    const dx = best.x - h.x,
      dy = best.y - h.y;
    const angle = Math.atan2(dy, dx);
    state.missiles.push({
      side,
      x: h.x,
      y: h.y,
      angle,
      target: best.ref,
      t: 0,
    });
    h.ammo.missile--;
    pushSound("missileLock");
    pushSound("missileFire");
  }

  function integrateMissiles(dtMs: number) {
    const survivors: Missile[] = [];
    for (const m of state.missiles) {
      m.t += dtMs;
      const target = m.target;
      const tx = target.x;
      const ty = target.y != null ? target.y : GROUND_LINE - 8;
      // Steer toward target, clamped to MISSILE_TURN rad/ms.
      const desired = Math.atan2(ty - m.y, tx - m.x);
      let diff = desired - m.angle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const turn = Math.max(-MISSILE_TURN * dtMs, Math.min(MISSILE_TURN * dtMs, diff));
      m.angle += turn;
      m.x += Math.cos(m.angle) * MISSILE_SPEED * dtMs;
      m.y += Math.sin(m.angle) * MISSILE_SPEED * dtMs;
      // Hit? (Skip the hit test if target is already dead.)
      const dead = !target || (target.hp != null && target.hp <= 0) || target.alive === false;
      const hit = !dead && Math.hypot(tx - m.x, ty - m.y) < 14;
      if (hit) {
        spawnExplosion(m.x, m.y, 26);
        applyExplosionDamage(m.x, m.y, m.side, 20, 26);
        continue;
      }
      if (
        dead ||
        m.t > MISSILE_LIFETIME ||
        m.x < 0 ||
        m.x > WORLD_W ||
        m.y < 0 ||
        m.y > GROUND_LINE
      ) {
        spawnExplosion(m.x, m.y, 18);
        continue;
      }
      survivors.push(m);
    }
    state.missiles = survivors;
    cullDead();
  }

  function spawnExplosion(x: number, y: number, r: number) {
    state.explosions.push({ x, y, r, t: 0 });
    pushSound("explosion");
  }

  function integrateExplosions(dtMs: any) {
    for (const e of state.explosions) e.t += dtMs;
    state.explosions = state.explosions.filter((e) => e.t < EXPLOSION_TTL_MS);
  }

  // Pilot parachutes drift down after a heli explodes. Enemy infantry
  // nearby can pick them off mid-fall (small per-frame chance). Landing
  // safely schedules a quick rebuild; getting shot schedules a longer one.
  function integrateParachutes(dtMs: number) {
    const survivors: Parachute[] = [];
    for (const p of state.parachutes || []) {
      p.y += PARACHUTE_FALL * dtMs;
      p.x += p.vx * dtMs;
      p.vx *= 0.98;
      // Enemy infantry within 80 px on the ground can ping the pilot.
      const enemyInfantryNearby = state.units.some(
        (u) =>
          u.side !== p.side &&
          u.kind === "infantry" &&
          Math.abs(u.x - p.x) < 80 &&
          p.y > GROUND_LINE - 80,
      );
      if (enemyInfantryNearby && Math.random() < 0.02) p.alive = false;
      if (!p.alive) {
        // KIA — longer rebuild delay, drop the parachute from sim.
        if (!p._heliRef._rebuildAt) {
          p._heliRef._rebuildAt = state.tMs + REBUILD_DELAY_KILLED;
        }
        continue;
      }
      if (p.y >= GROUND_LINE - 4) {
        // Touchdown — shorter rebuild, drop the parachute from sim.
        p._heliRef._rebuildAt = state.tMs + REBUILD_DELAY_NORMAL;
        continue;
      }
      survivors.push(p);
    }
    state.parachutes = survivors;
  }

  // Respawn dead helicopters once their rebuild timer elapses. Clears
  // _rebuildAt so the death branch in cullDead can re-fire on the next
  // death.
  function integrateHelicopterRebuild() {
    for (const h of state.helicopters) {
      if (h.alive) continue;
      if (h._rebuildAt && state.tMs >= h._rebuildAt) {
        const base = state.bases.find((b) => b.side === h.side);
        if (!base) continue;
        h.x = base.x;
        h.y = GROUND_LINE - 60 - 12;
        h.vx = 0;
        h.vy = 0;
        h.hp = 25;
        h.fuel = 1;
        h.ammo = { gun: 64, bomb: 4, missile: 2 };
        h.alive = true;
        h._rebuildAt = null;
      }
    }
  }

  // Manually order a unit for `side`, charging UNITS[kind].cost against
  // state.funds[side]. Returns true on success, false (no charge) when
  // the side can't afford it or the kind is unknown. Smart-missile is a
  // special case — instead of spawning a ground unit, it triggers an
  // immediate launchSmartMissile from the side's helicopter.
  //
  // NOTE: launchSmartMissile gates on h.ammo.missile > 0, so ordering a
  // smart missile while the chopper's missile stock is empty silently
  // succeeds at the funds layer but no missile flies. Tracked as a
  // follow-up — leaving as-is to match the plan exactly.
  function queueOrder(side: string, kind: string) {
    const def = unitDef(kind);
    if (!def) return false;
    if (state.funds[side] < def.cost) return false;
    state.funds[side] -= def.cost;
    if (kind === "smart-missile") {
      launchSmartMissile(side);
      return true;
    }
    spawnUnit(side, kind);
    return true;
  }

  // Multiplayer snapshot bridge. Host calls serialize() each broadcast
  // tick; joiner calls applySnapshot() on every received state packet.
  // applySnapshot keeps the same `state` object reference (assigns into
  // it) so the renderer's `game.state.*` reads stay live.
  function applySnapshot(snap: SerializedState) {
    Object.assign(state, hydrate(snap));
  }

  return {
    state,
    tick,
    input,
    launchSmartMissile,
    queueOrder,
    serialize: () => serialize(state),
    applySnapshot,
  };
}
