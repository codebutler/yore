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
// House graph (8 rooms):
//
//   Ground floor :  kitchen ↔ hall ↔ living ↔ dining
//   Stairs       :  hall (up) → bedroom    [vent shaft]
//   Upstairs     :  bedroom ↔ bathroom ↔ study
//   Goal         :  study (up) → attic
//
// Difficulty rises as you progress: ground floor has few hazards; the
// hall vent shaft demands ride-the-airflow technique; upstairs adds
// more clocks + sparker outlets; the study is densely packed before
// the vent ride into the attic.

export const START_ROOM_ID = 'kitchen';
export const GOAL_ROOM_ID  = 'attic';

// Floor + ceiling y-coords reused by game.js when laying out hazards.
export const FLOOR_Y = 320;
export const CEIL_Y  = 22;

export const ROOMS = {
  // ── Ground floor ─────────────────────────────────────────────────
  kitchen: {
    id: 'kitchen', label: 'Kitchen',
    spawn: { x: 40, y: 200 },
    exits: { right: 'hall' },
    hazards: [
      { kind: 'candle', x: 180, y: FLOOR_Y },
      { kind: 'candle', x: 260, y: FLOOR_Y },
      { kind: 'drip',   x: 340, y: CEIL_Y, _phase: 0 },
    ],
    pickups: [
      { kind: 'rubberband', x: 120, y: 240, taken: false },
      { kind: 'battery',    x: 420, y: 100, taken: false },
    ],
    vents: [
      // Right-edge floor vent — helps the player climb on the way out.
      { kind: 'vent', x: 460, y: FLOOR_Y - 4, w: 28 },
    ],
  },

  hall: {
    id: 'hall', label: 'Hall',
    spawn: { x: 40, y: 200 },
    exits: { left: 'kitchen', right: 'living', up: 'bedroom' },
    hazards: [
      { kind: 'outlet', x: 4,   y: 200, dir: +1 },
      { kind: 'outlet', x: 500, y: 140, dir: -1 },
      { kind: 'clock',  x: 220, y: FLOOR_Y, minX: 140, maxX: 360, dir: +1 },
    ],
    pickups: [
      { kind: 'rubberband', x: 240, y: 60,  taken: false },
    ],
    vents: [
      // Strong central vent shaft — this is the way up to the second floor.
      { kind: 'vent', x: 240, y: FLOOR_Y - 4, w: 32, strength: 0.42 },
    ],
  },

  living: {
    id: 'living', label: 'Living Room',
    spawn: { x: 40, y: 200 },
    exits: { left: 'hall', right: 'dining' },
    hazards: [
      { kind: 'candle', x: 80,  y: FLOOR_Y },
      { kind: 'candle', x: 140, y: FLOOR_Y },
      { kind: 'candle', x: 200, y: FLOOR_Y },
      { kind: 'drip',   x: 280, y: CEIL_Y, _phase: 500 },
      { kind: 'drip',   x: 380, y: CEIL_Y, _phase: 1500 },
      { kind: 'outlet', x: 4,   y: 100, dir: +1 },
    ],
    pickups: [
      { kind: 'battery', x: 420, y: 180, taken: false },
      { kind: 'balloon', x: 320, y: 60,  taken: false },
    ],
    vents: [],
  },

  dining: {
    id: 'dining', label: 'Dining Room',
    spawn: { x: 40, y: 200 },
    exits: { left: 'living' },
    hazards: [
      { kind: 'clock',  x: 120, y: FLOOR_Y, minX: 80,  maxX: 220, dir: +1 },
      { kind: 'clock',  x: 340, y: FLOOR_Y, minX: 280, maxX: 460, dir: -1 },
      { kind: 'candle', x: 250, y: FLOOR_Y },
    ],
    pickups: [
      { kind: 'battery',    x: 250, y: 80,  taken: false },
      { kind: 'rubberband', x: 480, y: 240, taken: false },
    ],
    vents: [
      // Tiny vent gives a fighting chance to climb out of the corner.
      { kind: 'vent', x: 60, y: FLOOR_Y - 4, w: 14 },
    ],
  },

  // ── Second floor (reached from hall via vent shaft) ──────────────
  bedroom: {
    id: 'bedroom', label: 'Bedroom',
    spawn: { x: 240, y: 280 },
    exits: { right: 'bathroom', down: 'hall' },
    hazards: [
      { kind: 'drip',   x: 100, y: CEIL_Y, _phase: 0    },
      { kind: 'drip',   x: 200, y: CEIL_Y, _phase: 1000 },
      { kind: 'drip',   x: 300, y: CEIL_Y, _phase: 2000 },
      { kind: 'candle', x: 440, y: FLOOR_Y },
    ],
    pickups: [
      { kind: 'balloon', x: 80,  y: 200, taken: false },
      { kind: 'battery', x: 420, y: 60,  taken: false },
    ],
    vents: [
      // Floor vent that lifts the plane into the down-exit to safety.
      { kind: 'vent', x: 460, y: FLOOR_Y - 4, w: 14 },
    ],
  },

  bathroom: {
    id: 'bathroom', label: 'Bathroom',
    spawn: { x: 40, y: 200 },
    exits: { left: 'bedroom', right: 'study' },
    hazards: [
      { kind: 'outlet', x: 4,   y: 80,  dir: +1 },
      { kind: 'outlet', x: 500, y: 220, dir: -1 },
      { kind: 'drip',   x: 200, y: CEIL_Y, _phase: 300  },
      { kind: 'drip',   x: 320, y: CEIL_Y, _phase: 1200 },
      { kind: 'clock',  x: 250, y: FLOOR_Y, minX: 100, maxX: 400, dir: +1 },
    ],
    pickups: [
      { kind: 'balloon', x: 260, y: 50,  taken: false },
    ],
    vents: [],
  },

  study: {
    id: 'study', label: 'Study',
    spawn: { x: 40, y: 200 },
    exits: { left: 'bathroom', up: 'attic' },
    hazards: [
      { kind: 'candle', x: 120, y: FLOOR_Y },
      { kind: 'candle', x: 180, y: FLOOR_Y },
      { kind: 'candle', x: 240, y: FLOOR_Y },
      { kind: 'candle', x: 300, y: FLOOR_Y },
      { kind: 'outlet', x: 500, y: 100, dir: -1 },
      { kind: 'clock',  x: 380, y: FLOOR_Y, minX: 340, maxX: 470, dir: +1 },
    ],
    pickups: [
      { kind: 'battery',    x: 460, y: 60,  taken: false },
      { kind: 'rubberband', x: 60,  y: 60,  taken: false },
    ],
    vents: [
      // Narrower vent shaft to the attic; off-center, has to be threaded.
      { kind: 'vent', x: 200, y: FLOOR_Y - 4, w: 18, strength: 0.44 },
    ],
  },

  // ── Goal ────────────────────────────────────────────────────────
  attic: {
    id: 'attic', label: 'Attic',
    spawn: { x: 40, y: 200 },
    exits: { down: 'study' },
    hazards: [],
    pickups: [
      // Victory clutch — sweep these up before the win pops.
      { kind: 'battery',    x: 160, y: 200, taken: false },
      { kind: 'rubberband', x: 240, y: 200, taken: false },
      { kind: 'rubberband', x: 320, y: 200, taken: false },
    ],
    vents: [],
    goal: true,
  },
};

export function spawnFor(room) {
  return room?.spawn || { x: 60, y: 180 };
}
