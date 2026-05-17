// Hand-designed house layout. Each room is a literal — hazards, pickups,
// vents, spawn, and per-side exits keyed by 'left' | 'right' | 'up' |
// 'down'. The graph forms a loosely-connected mansion the player
// traverses from the kitchen (start) up to the attic (goal).
//
// Coordinates are room-local pixels (top-left origin, 512x342 playfield).
// Interior walls are not modelled in v1; each room is one open chamber
// so the physics stays simple.
//
// Exits use the convention that the plane enters from the OPPOSITE side
// at the same perpendicular offset (exit right at y=120 -> enter left at
// y=120 in the neighbour room). Spawn points are consulted on first
// entry to the room and on respawn after death.
//
// This commit lands a minimal two-room graph (kitchen + hall) so
// transitions are testable end-to-end. The full ~8-room mansion lands
// in step 11.

export const START_ROOM_ID = 'kitchen';
export const GOAL_ROOM_ID  = 'attic';

// Floor + ceiling y-coords reused by game.js when laying out hazards.
export const FLOOR_Y = 320;
export const CEIL_Y  = 22;

export const ROOMS = {
  kitchen: {
    id: 'kitchen', label: 'Kitchen',
    spawn: { x: 40, y: 200 },
    exits: { right: 'hall' },
    hazards: [
      { kind: 'candle', x: 180, y: FLOOR_Y },
      { kind: 'candle', x: 260, y: FLOOR_Y },
      { kind: 'outlet', x: 500, y: 140, dir: -1 },
      { kind: 'drip',   x: 340, y: CEIL_Y, _phase: 0 },
      { kind: 'clock',  x: 120, y: FLOOR_Y, minX: 80, maxX: 160, dir: +1 },
    ],
    pickups: [
      { kind: 'rubberband', x: 220, y: 240, taken: false },
      { kind: 'battery',    x: 420, y: 100, taken: false },
      { kind: 'balloon',    x: 320, y: 60,  taken: false },
    ],
    vents: [
      { kind: 'vent', x: 460, y: FLOOR_Y - 4, w: 28 },
    ],
  },

  hall: {
    id: 'hall', label: 'Hall',
    spawn: { x: 40, y: 200 },
    exits: { left: 'kitchen' },
    hazards: [
      { kind: 'candle', x: 200, y: FLOOR_Y },
      { kind: 'clock',  x: 320, y: FLOOR_Y, minX: 260, maxX: 460, dir: +1 },
    ],
    pickups: [
      { kind: 'battery', x: 400, y: 200, taken: false },
    ],
    vents: [],
  },

  // attic stub so START/GOAL constants always resolve. Real attic +
  // remaining mansion lands in step 11.
  attic: {
    id: 'attic', label: 'Attic',
    spawn: { x: 40, y: 200 },
    exits: {},
    hazards: [],
    pickups: [],
    vents: [],
    goal: true,
  },
};

export function spawnFor(room) {
  return room?.spawn || { x: 60, y: 180 };
}
