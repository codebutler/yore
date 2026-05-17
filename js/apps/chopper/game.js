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

  function tick(_dtMs) {
    // No-op for now. Task 11+ will fill this in.
    state.tick++;
    state.tMs += _dtMs;
  }

  function input(_side, _partial) {
    // Wired in Task 4.
  }

  return { state, tick, input };
}
