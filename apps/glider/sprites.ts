// 1-bit sprite definitions for Glider. Each sprite is a 2D array of 0/1
// rows; 1 = filled pixel in the foreground colour. The render pipeline
// in game.js walks each row and emits one ctx.fillRect per filled pixel
// — cheap on a 512x342 canvas, trivially invertible under dark mode.
//
// Sprites land in this file as they're needed by the build steps: the
// plane sprite comes in with manual movement, hazards arrive later
// alongside their collision logic.

export const PLANE_W = 11;
export const PLANE_H = 5;

// Plane sprite — paper airplane chevron facing right by default. When
// plane.facing === -1 the renderer mirrors it horizontally.
export const PLANE = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
];

// Vent grille — 14x4 strip of slats. Drawn on the floor (or ceiling);
// lift is applied while the plane bbox overlaps the vent column.
export const VENT = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1],
  [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
];

// Candle body — 5px wide tapered wax column, 7 tall.
export const CANDLE_BODY = [
  [0, 1, 1, 1, 0],
  [0, 1, 1, 1, 0],
  [0, 1, 1, 1, 0],
  [0, 1, 1, 1, 0],
  [0, 1, 1, 1, 0],
  [1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1],
];

// Flame frames — two-tick flicker, 5x4 each. The flame is the dangerous
// hitbox; the body underneath is decorative wax.
export const CANDLE_FLAME = [
  [
    [0, 0, 1, 0, 0],
    [0, 1, 1, 1, 0],
    [0, 1, 1, 1, 0],
    [0, 0, 1, 0, 0],
  ],
  [
    [0, 1, 0, 0, 0],
    [0, 1, 1, 1, 0],
    [0, 1, 1, 1, 0],
    [0, 0, 1, 0, 0],
  ],
];

// Wall outlet — 8x10 plate with two sockets. Mounted on the side walls;
// sparks shoot horizontally on a 2-second cycle.
export const OUTLET = [
  [1, 1, 1, 1, 1, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 1, 1, 0, 1, 1, 1],
  [1, 0, 1, 1, 0, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 1, 1, 0, 1, 1, 1],
  [1, 0, 1, 1, 0, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 1, 1, 1, 1, 1, 1, 1],
];

// Spark tip — fuzz at the end of the bolt during the active window.
export const SPARK_TIP = [
  [0, 1, 0],
  [1, 1, 1],
  [0, 1, 0],
];

// Ceiling drip head — small spout mounted on the ceiling band.
export const DRIP_HEAD = [
  [0, 1, 1, 1, 0],
  [1, 1, 1, 1, 1],
  [0, 1, 1, 1, 0],
];

// Falling droplet — 3x4 teardrop.
export const DROPLET = [
  [0, 1, 0],
  [1, 1, 1],
  [1, 1, 1],
  [0, 1, 0],
];

// Splash burst frames (2) — drawn when a droplet hits the floor.
export const SPLASH = [
  [
    [1, 0, 1, 0, 1],
    [0, 1, 1, 1, 0],
  ],
  [
    [0, 1, 0, 1, 0],
    [1, 1, 1, 1, 1],
  ],
];

// Pickups — all 8x8 so they share the collection grid. Battery grants
// a life, balloon grants temporary anti-gravity, rubber band is pure
// score (in the original it was ammo for a non-existent shooting
// mechanic; here it's just a collectible).
export const BATTERY = [
  [0, 0, 1, 1, 1, 1, 0, 0],
  [0, 1, 1, 1, 1, 1, 1, 0],
  [1, 1, 1, 0, 0, 1, 1, 1],
  [1, 1, 1, 0, 0, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1],
  [1, 1, 0, 1, 1, 0, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 0],
];

export const BALLOON = [
  [0, 0, 1, 1, 1, 1, 0, 0],
  [0, 1, 1, 1, 1, 1, 1, 0],
  [1, 1, 1, 1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 0],
  [0, 0, 1, 1, 1, 1, 0, 0],
  [0, 0, 0, 1, 1, 0, 0, 0],
  [0, 0, 0, 1, 1, 0, 0, 0],
];

export const RUBBERBAND = [
  [0, 1, 1, 1, 1, 1, 1, 0],
  [1, 1, 0, 0, 0, 0, 1, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 1],
  [1, 1, 0, 0, 0, 0, 1, 1],
  [0, 1, 1, 1, 1, 1, 1, 0],
];

// Wind-up clock — 12x10, brass key on top, walks left/right along the
// floor between configured limits. Continuous hitbox while on screen.
export const CLOCK = [
  [0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  [1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1],
  [1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 1],
  [1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1],
  [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
];

/** Every sprite by name, a frame as `<name><n>`, so a picture names the
 *  sprites it shows and the playfield worker draws them from this table. */
export const SPRITES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  plane: PLANE,
  vent: VENT,
  candleBody: CANDLE_BODY,
  candleFlame0: CANDLE_FLAME[0]!,
  candleFlame1: CANDLE_FLAME[1]!,
  outlet: OUTLET,
  sparkTip: SPARK_TIP,
  dripHead: DRIP_HEAD,
  droplet: DROPLET,
  splash0: SPLASH[0]!,
  splash1: SPLASH[1]!,
  battery: BATTERY,
  balloon: BALLOON,
  rubberband: RUBBERBAND,
  clock: CLOCK,
};
