import { requiredValue as checkedInvariant } from "../required-value.ts";
// Shared effect programs, timing, noise and geometry. Host modules only realize these values.

/** Noise tile size (power of two — WebGL1 needs that for gl.REPEAT). */
export const NOISE_SIZE = 128;

/**
 * One close-effect look. The shaders receive a fixed uniform/attribute
 * surface (documented on `FRONT_GLSL` and in `drawRun`); everything else is
 * the style's business.
 */
export interface DissolveStyle {
  /** Program label for shader-compile diagnostics. */
  readonly name: string;
  /**
   * Fragment shader for the window quad (`a_clip`/`a_uv` → `v_uv`). Omit for
   * a style whose particles ARE the window (see `grid`): nothing draws the
   * picture but the motes.
   */
  readonly quadFrag?: string;
  /** Vertex shader for the `gl.POINTS` particles (`a_seed`); omit with 0 particles. */
  readonly partVert?: string;
  readonly partFrag?: string;
  /**
   * Particle count (0 for none); each gets a fixed random (u, v, jitter, size)
   * seed. Ignored when `grid` is set — the grid decides the count.
   */
  readonly particles: number;
  /**
   * Tile the window into square cells, one particle per cell, instead of
   * scattering random seeds: seed (u, v) is the cell's center, jitter is a
   * coherent noise sample there (so the front stays ragged, not speckled),
   * and the shader gets the cell's size as `u_cell` (uv) / `u_cellPx` (css
   * px). Cells are at least `minPx` wide, grown so no window exceeds
   * `maxCells` particles.
   */
  readonly grid?: { readonly minPx: number; readonly maxCells: number };
  /** `additive` for light (embers); `normal` for opaque matter (dust). */
  readonly particleBlend: "additive" | "normal";
  readonly baseDuration: number;
  /**
   * Hinge the quad on its top edge and tip the bottom away from the viewer,
   * `degrees` at full progress, under a perspective of `perspective` px —
   * the same picture as CSS `perspective(Npx) rotateX(-deg)` about
   * `transform-origin: 50% 0`. Omit for a flat quad.
   */
  readonly tilt?: { readonly degrees: number; readonly perspective: number };
  /**
   * Direction the front travels, in window uv, when there is no origin —
   * `[0, -1]` climbs from the bottom edge, `[1, 0]` sweeps left to right.
   * Axis-aligned unit vectors only.
   */
  readonly sweep: readonly [number, number];
}

// a_clip is a full clip-space position (w included) so a tilted quad's uv
// interpolates perspective-correctly after the divide — see quadCorners().
export const QUAD_VERT = `
  attribute vec4 a_clip;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = a_clip;
  }
`;

// How far a point (window uv) is from where the dissolve starts, 0..1. Radial
// mode measures in screen pixels from the origin, so the front is a circle on
// screen, and normalizes between the rect's nearest and farthest points from
// it — the effect starts at once and finishes on schedule wherever the origin
// is (even outside the rect, for a cluster member that didn't own the button).
// Linear mode projects onto the style's sweep axis. Shared by both passes of
// every style: the quad's front and the particles' ignition MUST agree.
export const FRONT_GLSL = `
  uniform float u_radial;   // 0: linear sweep along u_sweep, 1: out from u_origin
  uniform vec2 u_sweep;     // axis-aligned unit direction for the linear sweep
  uniform vec2 u_origin;    // origin in window uv (may lie outside 0..1)
  uniform vec2 u_px;        // window size in px
  uniform vec2 u_range;     // nearest, farthest px distance from the origin
  float frontDist(vec2 uv) {
    if (u_radial < 0.5) {
      // dot() runs -1..0 for a negative axis; the max() terms shift it to 0..1.
      return clamp(dot(uv, u_sweep) + max(0.0, -u_sweep.x) + max(0.0, -u_sweep.y), 0.0, 1.0);
    }
    float r = length((uv - u_origin) * u_px);
    return clamp((r - u_range.x) / max(u_range.y - u_range.x, 1.0), 0.0, 1.0);
  }
`;

/** The noise tile as a function of texel coords (any real x/y; it wraps). */
export function noiseField(): (x: number, y: number) => number {
  const octave = (cells: number) => {
    const g: number[] = [];
    for (let i = 0; i < cells * cells; i++) g.push(Math.random());
    return (x: number, y: number) => {
      // Wrap the lattice so the tile repeats seamlessly.
      const fx = (x / NOISE_SIZE) * cells;
      const fy = (y / NOISE_SIZE) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const at = (ix: number, iy: number) =>
        checkedInvariant(
          g[(((iy % cells) + cells) % cells) * cells + (((ix % cells) + cells) % cells)],
          "Dissolve noise lattice",
        );
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      const bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      return top + (bot - top) * sy;
    };
  };
  const a = octave(6);
  const b = octave(14);
  return (x, y) => Math.min(1, Math.max(0, a(x, y) * 0.65 + b(x, y) * 0.35));
}

export type RectLike = { left: number; top: number; width: number; height: number };

/** Where the dissolve starts, precomputed for frontDist(). */
export type DissolveOrigin = { u: number; v: number; near: number; far: number };

/**
 * The origin rect's center in `rect`'s uv, plus the nearest and farthest
 * distances (px) from it to any point of `rect`. Null means a linear sweep
 * along the style's axis.
 */
export function dissolveOrigin(
  rect: RectLike,
  origin: RectLike | null | undefined,
): DissolveOrigin | null {
  if (!origin || !(origin.width >= 0) || !(origin.height >= 0)) return null;
  const x = origin.left + origin.width / 2 - rect.left;
  const y = origin.top + origin.height / 2 - rect.top;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const nearX = Math.max(0, -x, x - rect.width);
  const nearY = Math.max(0, -y, y - rect.height);
  const farX = Math.max(Math.abs(x), Math.abs(x - rect.width));
  const farY = Math.max(Math.abs(y), Math.abs(y - rect.height));
  return {
    u: x / rect.width,
    v: y / rect.height,
    near: Math.hypot(nearX, nearY),
    far: Math.hypot(farX, farY),
  };
}

/**
 * The window quad's six clip-space vertices (two triangles, vec4 each) for
 * `rect` in a `vw`×`vh` viewport, hinged on its top edge and tipped
 * `degrees` away from the viewer under a `perspective` px camera. Zero
 * degrees is the flat quad with w = 1. Rows below the top edge get x pulled
 * toward the window's centre line and y toward the top, and w > 1 so the
 * texture interpolates perspective-correctly — the same picture CSS draws
 * for `perspective(Npx) rotateX(-deg)` about `transform-origin: 50% 0`.
 */
export function quadCorners(
  rect: RectLike,
  vw: number,
  vh: number,
  degrees = 0,
  perspective = 1200,
): Float32Array {
  const { left, top, width, height } = rect;
  const cx = left + width / 2;
  const theta = (degrees * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const project = (x: number, y: number): [number, number, number, number] => {
    const dy = y - top;
    const z = dy * sin; // depth away from the viewer
    const s = perspective / Math.max(1, perspective + z);
    const px = cx + (x - cx) * s;
    const py = top + dy * cos * s;
    const w = 1 / s;
    return [((px / vw) * 2 - 1) * w, (1 - (py / vh) * 2) * w, 0, w];
  };
  const tl = project(left, top);
  const tr = project(left + width, top);
  const br = project(left + width, top + height);
  const bl = project(left, top + height);
  return new Float32Array([...tl, ...tr, ...br, ...tl, ...br, ...bl]);
}

// a_seed: (u, v, jitter, size). Everything a particle does is derived from it
// plus u_progress — no per-frame buffer updates.
export function randomSeeds(count: number): Float32Array {
  const data = new Float32Array(count * 4);
  for (let i = 0; i < data.length; i++) data[i] = Math.random();
  return data;
}

/** Grid dimensions for `rect`: square cells of at least `minPx`, grown until
 *  the count fits `maxCells`. `floor` (not `round`) so both axes rounding up
 *  cannot exceed the cap or shrink a cell below `minPx`. */
export function gridCells(
  rect: RectLike,
  grid: { minPx: number; maxCells: number },
): { cols: number; rows: number } {
  const area = Math.max(0, rect.width) * Math.max(0, rect.height);
  const px = Math.max(grid.minPx, Math.sqrt(area / Math.max(1, grid.maxCells)));
  return {
    cols: Math.max(1, Math.floor(rect.width / px)),
    rows: Math.max(1, Math.floor(rect.height / px)),
  };
}

/**
 * One seed per grid cell: (center u, center v, jitter, size). Jitter samples
 * the same two-octave noise mix the burn quad reads (~one tile per 190 px),
 * so neighbouring cells ignite together and the front stays ragged.
 */
export function gridSeeds(
  rect: RectLike,
  cols: number,
  rows: number,
  noise: (x: number, y: number) => number = noiseField(),
): Float32Array {
  const data = new Float32Array(cols * rows * 4);
  const sx = (rect.width / 190) * NOISE_SIZE;
  const sy = (rect.height / 190) * NOISE_SIZE;
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5) / cols;
      const v = (r + 0.5) / rows;
      data[i++] = u;
      data[i++] = v;
      data[i++] =
        noise(u * sx, v * sy) * 0.6 +
        noise(u * sx * 3.1 + 0.53 * NOISE_SIZE, v * sy * 3.1 + 0.53 * NOISE_SIZE) * 0.4;
      data[i++] = Math.random();
    }
  }
  return data;
}
