// Hand-pixeled 1-bit sprites. Each sprite is { w, h, pixels } where
// pixels is a w*h Uint8Array, 1 = filled, 0 = transparent. drawSprite
// renders into a 2D context with the given color, one fillRect per
// filled pixel (small bitmaps, fine on modern GPUs).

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
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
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
}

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

export function drawSprite(ctx: CanvasCtx, sprite: Sprite, x: number, y: number, color: string) {
  ctx.fillStyle = color;
  const { w, h, pixels } = sprite;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      if (pixels[py * w + px]) ctx.fillRect(x + px, y + py, 1, 1);
    }
  }
}

// Rotor disc — drawn as an ellipse rather than a bitmap so it can
// animate by oscillating its squash factor each frame.
export function drawRotor(
  ctx: CanvasCtx,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  color: string,
) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(cx, cy, halfW, halfH, 0, 0, Math.PI * 2);
  ctx.fill();
}
