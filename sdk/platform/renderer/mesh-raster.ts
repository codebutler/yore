// A software triangle rasterizer for MeshView, for a worker surface the host
// cannot bind WebGL to (the iOS desktop and a native desktop without ANGLE
// hand the worker RGBA pixel surfaces). It draws what mesh-worker.ts's
// shaders draw — the same camera, the same two-sided key-and-fill lighting —
// with the lighting evaluated per vertex (Gouraud) instead of per pixel, and
// a depth buffer. Pure and headless: it writes into the buffers it is given.
/** A triangle mesh: xyz positions, matching normals, triangle indices (a
 *  MeshView geometry, or a tessellated one in typed arrays). */
export interface RasterMesh {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export interface MeshRasterTarget {
  readonly width: number;
  readonly height: number;
  /** RGBA, row-major, `width * height * 4` bytes. */
  readonly pixels: Uint8ClampedArray;
  /** One depth per pixel (normalized device z; smaller is nearer). */
  readonly depth: Float32Array;
}

export function createMeshRasterTarget(width: number, height: number): MeshRasterTarget {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  return {
    width: w,
    height: h,
    pixels: new Uint8ClampedArray(w * h * 4),
    depth: new Float32Array(w * h),
  };
}

export interface MeshRasterView {
  /** Column-major 4×4 model-view (rotation and translation only). */
  readonly modelView: Float32Array;
  /** Column-major 4×4 perspective projection. */
  readonly projection: Float32Array;
  readonly color: readonly [number, number, number];
}

const KEY = normalize3(0.6, 0.9, 0.8);
const FILL = normalize3(-0.7, 0.2, 0.4);

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/** The fragment shader's lighting, for one eye-space point and normal: the
 *  colour channels (0..1, unclamped) into `out` at `at`. */
function shade(
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  color: readonly [number, number, number],
  out: Float32Array,
  at: number,
): void {
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  const vl = Math.hypot(px, py, pz) || 1;
  const vx = -px / vl;
  const vy = -py / vl;
  const vz = -pz / vl;
  const key = Math.max(nx * KEY[0] + ny * KEY[1] + nz * KEY[2], 0);
  const fill = Math.max(nx * FILL[0] + ny * FILL[1] + nz * FILL[2], 0) * 0.35;
  let hx = KEY[0] + vx;
  let hy = KEY[1] + vy;
  let hz = KEY[2] + vz;
  const hl = Math.hypot(hx, hy, hz) || 1;
  hx /= hl;
  hy /= hl;
  hz /= hl;
  const spec = Math.pow(Math.max(nx * hx + ny * hy + nz * hz, 0), 48) * 0.6;
  const diffuse = 0.18 + key * 0.85 + fill;
  out[at] = color[0] * diffuse + spec;
  out[at + 1] = color[1] * diffuse + spec;
  out[at + 2] = color[2] * diffuse + spec;
}

/** Clears the target to opaque black and draws the mesh into it. */
export function rasterizeMesh(
  target: MeshRasterTarget,
  mesh: RasterMesh,
  view: MeshRasterView,
): void {
  const { width, height, pixels, depth } = target;
  pixels.fill(0);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  depth.fill(Infinity);
  const { positions, normals, indices } = mesh;
  const count = positions.length / 3;
  const m = view.modelView;
  const p = view.projection;
  // Per vertex: window x, y, NDC z, clip w, and the front and back colours.
  const sx = new Float32Array(count);
  const sy = new Float32Array(count);
  const sz = new Float32Array(count);
  const sw = new Float32Array(count);
  const front = new Float32Array(count * 3);
  const back = new Float32Array(count * 3);
  const m0 = m[0] ?? 0,
    m1 = m[1] ?? 0,
    m2 = m[2] ?? 0,
    m4 = m[4] ?? 0,
    m5 = m[5] ?? 0,
    m6 = m[6] ?? 0,
    m8 = m[8] ?? 0,
    m9 = m[9] ?? 0,
    m10 = m[10] ?? 0,
    m12 = m[12] ?? 0,
    m13 = m[13] ?? 0,
    m14 = m[14] ?? 0;
  for (let v = 0; v < count; v++) {
    const x = positions[v * 3] ?? 0;
    const y = positions[v * 3 + 1] ?? 0;
    const z = positions[v * 3 + 2] ?? 0;
    const ex = m0 * x + m4 * y + m8 * z + m12;
    const ey = m1 * x + m5 * y + m9 * z + m13;
    const ez = m2 * x + m6 * y + m10 * z + m14;
    const cx = (p[0] ?? 0) * ex + (p[4] ?? 0) * ey + (p[8] ?? 0) * ez + (p[12] ?? 0);
    const cy = (p[1] ?? 0) * ex + (p[5] ?? 0) * ey + (p[9] ?? 0) * ez + (p[13] ?? 0);
    const cz = (p[2] ?? 0) * ex + (p[6] ?? 0) * ey + (p[10] ?? 0) * ez + (p[14] ?? 0);
    const cw = (p[3] ?? 0) * ex + (p[7] ?? 0) * ey + (p[11] ?? 0) * ez + (p[15] ?? 0);
    sw[v] = cw;
    if (cw > 0) {
      sx[v] = ((cx / cw) * 0.5 + 0.5) * width;
      // Window y grows downward here; GL's grows upward.
      sy[v] = (0.5 - (cy / cw) * 0.5) * height;
      sz[v] = cz / cw;
    }
    // Rotation-only model-view: its upper 3×3 is the normal matrix.
    const nx0 = normals[v * 3] ?? 0;
    const ny0 = normals[v * 3 + 1] ?? 0;
    const nz0 = normals[v * 3 + 2] ?? 0;
    const nx = m0 * nx0 + m4 * ny0 + m8 * nz0;
    const ny = m1 * nx0 + m5 * ny0 + m9 * nz0;
    const nz = m2 * nx0 + m6 * ny0 + m10 * nz0;
    shade(ex, ey, ez, nx, ny, nz, view.color, front, v * 3);
    shade(ex, ey, ez, -nx, -ny, -nz, view.color, back, v * 3);
  }
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] ?? 0;
    const b = indices[t + 1] ?? 0;
    const c = indices[t + 2] ?? 0;
    // Behind the camera's near side: the camera never goes inside a mesh,
    // so such a triangle is dropped rather than clipped.
    if ((sw[a] ?? 0) <= 0 || (sw[b] ?? 0) <= 0 || (sw[c] ?? 0) <= 0) continue;
    const ax = sx[a] ?? 0,
      ay = sy[a] ?? 0,
      bx = sx[b] ?? 0,
      by = sy[b] ?? 0,
      cx = sx[c] ?? 0,
      cy = sy[c] ?? 0;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0) continue;
    // Counter-clockwise in GL's y-up window space is front-facing; with y
    // down that is a negative area here.
    const colors = area < 0 ? front : back;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minX > maxX || minY > maxY) continue;
    const inverse = 1 / area;
    const az = sz[a] ?? 0,
      bz = sz[b] ?? 0,
      cz = sz[c] ?? 0;
    const ar = colors[a * 3] ?? 0,
      ag = colors[a * 3 + 1] ?? 0,
      ab = colors[a * 3 + 2] ?? 0;
    const br = colors[b * 3] ?? 0,
      bg = colors[b * 3 + 1] ?? 0,
      bb = colors[b * 3 + 2] ?? 0;
    const cr = colors[c * 3] ?? 0,
      cg = colors[c * 3 + 1] ?? 0,
      cb = colors[c * 3 + 2] ?? 0;
    // Edge functions at pixel centres, stepped across each row.
    const w0dx = (by - cy) * inverse;
    const w1dx = (cy - ay) * inverse;
    const w2dx = (ay - by) * inverse;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const px = minX + 0.5;
      let w0 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * inverse;
      let w1 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * inverse;
      let w2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * inverse;
      let row = y * width + minX;
      for (let x = minX; x <= maxX; x++, row++, w0 += w0dx, w1 += w1dx, w2 += w2dx) {
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        if (z < -1 || z >= (depth[row] ?? Infinity)) continue;
        depth[row] = z;
        const o = row * 4;
        pixels[o] = (w0 * ar + w1 * br + w2 * cr) * 255;
        pixels[o + 1] = (w0 * ag + w1 * bg + w2 * cg) * 255;
        pixels[o + 2] = (w0 * ab + w1 * bb + w2 * cb) * 255;
      }
    }
  }
}
