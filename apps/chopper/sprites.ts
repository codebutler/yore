// Hand-pixeled 1-bit sprites. Each sprite is { w, h, pixels } where
// pixels is a w*h Uint8Array, 1 = filled, 0 = transparent. drawSprite
// expands the small bitmap into semantic scene rectangles.
//
import type { CanvasPrimitive, RgbColor } from "../../../sdk/platform/renderer/types.ts";

// A hand-pixeled 1-bit sprite: w×h, pixels is a w*h Uint8Array (1 = filled).
export interface Sprite {
  w: number;
  h: number;
  pixels: Uint8Array;
}

function bitmap(w: number, h: number, rows: string[]): Sprite {
  // rows is an array of strings of length w, '#' = filled, ' ' = empty.
  const pixels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = rows[y];
    for (let x = 0; x < w; x++) {
      pixels[y * w + x] = r && r[x] && r[x] !== " " && r[x] !== "." ? 1 : 0;
    }
  }
  return { w, h, pixels };
}

// Helicopter body — 36×18, facing right. Cockpit bulge front, tail
// stretches back, skids underneath.
export const HELICOPTER_RIGHT = bitmap(36, 18, [
  "....................................",
  "...........#####....................",
  "..........#######...................",
  ".........#########......##..........",
  "........###########..####...........",
  "......################..............",
  ".....###################............",
  "......##################............",
  ".......################.............",
  ".......###..############............",
  ".....###....############............",
  "....###.....############............",
  ".....##......##########.............",
  "..............########..............",
  ".....#####......#####...............",
  "....#######....########.............",
  "......##........##......##..........",
  "....................................",
]);

// Mirror for left-facing.
export const HELICOPTER_LEFT = (() => {
  const s = HELICOPTER_RIGHT;
  const pixels = new Uint8Array(s.w * s.h);
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      pixels[y * s.w + (s.w - 1 - x)] = s.pixels[y * s.w + x];
    }
  }
  return { w: s.w, h: s.h, pixels };
})();

// Parachute — 16×14, canopy on top, suspension lines, pilot legs
// dangling below. Drawn so (x, y) anchors the top-left.
export const PARACHUTE = bitmap(16, 14, [
  ".....######.....",
  "...##########...",
  "..############..",
  ".##############.",
  ".#.#.#.#.#.#.#.#",
  ".##############.",
  "..#..........#..",
  "...##........##.",
  "....##......##..",
  ".....##....##...",
  "......##..##....",
  ".......####.....",
  ".......####.....",
  ".......####.....",
]);

export function drawSprite(
  ctx: CanvasPrimitive[],
  sprite: Sprite,
  x: number,
  y: number,
  color: RgbColor,
) {
  const { w, h, pixels } = sprite;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      if (pixels[py * w + px])
        ctx.push({ type: "rectangle", origin: [x + px, y + py], size: [1, 1], fill: color });
    }
  }
}

// Rotor disc — represented as a semantic circle so it can animate by
// oscillating its radius each frame.
export function drawRotor(
  ctx: CanvasPrimitive[],
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  color: RgbColor,
) {
  ctx.push({ type: "circle", center: [cx, cy], radius: Math.max(halfW, halfH), fill: color });
}
