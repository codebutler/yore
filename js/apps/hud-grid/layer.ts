// HUD Grid wallpaper geometry — pure, bun-tested. index.ts turns these into
// canvas-grid primitives.
export type Tick = { x1: number; y1: number; x2: number; y2: number; major: boolean };
export type Drift = { x: number; y: number; text: string };
export const DRIFT_SPEED = 6; // px/s

// A 4px tick every 5 cells along all four screen edges, 12px every 20.
export function edgeTicks(W: number, H: number, CELL: number): Tick[] {
  const out: Tick[] = [];
  const step = CELL * 5;
  for (let x = 0; x <= W; x += step) {
    const major = x % (CELL * 20) === 0;
    const len = major ? 12 : 4;
    out.push({ x1: x, y1: 0, x2: x, y2: len, major }, { x1: x, y1: H, x2: x, y2: H - len, major });
  }
  for (let y = 0; y <= H; y += step) {
    const major = y % (CELL * 20) === 0;
    const len = major ? 12 : 4;
    out.push({ x1: 0, y1: y, x2: len, y2: y, major }, { x1: W, y1: y, x2: W - len, y2: y, major });
  }
  return out;
}

// Four L-shaped corner brackets (top-left, top-right, bottom-right,
// bottom-left), each a three-point polyline with the corner in the middle.
export function bracketPaths(W: number, H: number, arm = 40, inset = 16): [number, number][][] {
  const l = inset;
  const t = inset;
  const r = W - inset;
  const b = H - inset;
  return [
    [
      [l, t + arm],
      [l, t],
      [l + arm, t],
    ],
    [
      [r - arm, t],
      [r, t],
      [r, t + arm],
    ],
    [
      [r, b - arm],
      [r, b],
      [r - arm, b],
    ],
    [
      [l + arm, b],
      [l, b],
      [l, b - arm],
    ],
  ];
}

const HEX = "0123456789ABCDEF";
const hexPair = (rand: () => number) =>
  HEX[Math.floor(rand() * 16) % 16]! + HEX[Math.floor(rand() * 16) % 16]!;

export function makeDrift(n: number, W: number, H: number, rand: () => number): Drift[] {
  return Array.from({ length: n }, () => ({ x: rand() * W, y: rand() * H, text: hexPair(rand) }));
}

// Rise DRIFT_SPEED px/s; a glyph that leaves the top respawns just below the
// bottom edge with a fresh hex pair.
export function stepDrift(glyphs: Drift[], dt: number, H: number, rand: () => number): Drift[] {
  return glyphs.map((g) => {
    const y = g.y - DRIFT_SPEED * dt;
    return y < 0 ? { x: g.x, y: H + 12, text: hexPair(rand) } : { ...g, y };
  });
}
