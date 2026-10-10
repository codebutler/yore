// Generic bicubic Bezier tessellation. Evaluated in the mesh renderer worker.

export interface TriangleMesh {
  /** xyz per vertex, in the input coordinate frame. */
  readonly positions: Float32Array;
  /** Unit normals, xyz per vertex, same frame. */
  readonly normals: Float32Array;
  /** Triangle list. */
  readonly indices: Uint16Array;
}

/** Cubic Bernstein basis and its derivative at t. */
function bernstein(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t];
}
function bernsteinDerivative(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [-3 * s * s, 3 * s * s - 6 * t * s, 6 * t * s - 3 * t * t, 3 * t * t];
}

/** Evaluate a patch's surface point and its two partials at (u, v). */
function evalPatch(
  controlPoints: readonly number[],
  patches: readonly number[],
  patch: number,
  u: number,
  v: number,
  out: { p: number[]; du: number[]; dv: number[] },
): void {
  const bu = bernstein(u);
  const bv = bernstein(v);
  const dbu = bernsteinDerivative(u);
  const dbv = bernsteinDerivative(v);
  out.p[0] = out.p[1] = out.p[2] = 0;
  out.du[0] = out.du[1] = out.du[2] = 0;
  out.dv[0] = out.dv[1] = out.dv[2] = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const cp = (patches[patch * 16 + r * 4 + c] - 1) * 3;
      const w = bu[r] * bv[c];
      const wu = dbu[r] * bv[c];
      const wv = bu[r] * dbv[c];
      for (let k = 0; k < 3; k++) {
        const x = controlPoints[cp + k];
        out.p[k] += w * x;
        out.du[k] += wu * x;
        out.dv[k] += wv * x;
      }
    }
  }
}

function cross(a: number[], b: number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * Tessellate every patch into a `segments × segments` quad grid (two
 * triangles per quad). Normals are analytic (∂P/∂u × ∂P/∂v) except at the
 * degenerate pole rows (the lid knob's tip, the bottom center) where one
 * partial vanishes and the cross product is zero; there the normal is taken
 * from a point nudged slightly inside the patch, which keeps every normal
 * unit-length instead of NaN.
 */
export function tessellatePatches(
  controlPoints: readonly number[],
  patches: readonly number[],
  segments: number,
): TriangleMesh {
  const PATCH_COUNT = patches.length / 16;
  const n = Math.max(1, Math.floor(segments));
  const verticesPerPatch = (n + 1) * (n + 1);
  const positions = new Float32Array(PATCH_COUNT * verticesPerPatch * 3);
  const normals = new Float32Array(PATCH_COUNT * verticesPerPatch * 3);
  const indices = new Uint16Array(PATCH_COUNT * n * n * 6);
  const scratch = { p: [0, 0, 0], du: [0, 0, 0], dv: [0, 0, 0] };
  const NUDGE = 1e-3;
  let vi = 0;
  let ii = 0;
  for (let patch = 0; patch < PATCH_COUNT; patch++) {
    const base = vi;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      for (let j = 0; j <= n; j++) {
        const v = j / n;
        evalPatch(controlPoints, patches, patch, u, v, scratch);
        positions.set(scratch.p, vi * 3);
        let nrm = cross(scratch.du, scratch.dv);
        let len = Math.hypot(nrm[0], nrm[1], nrm[2]);
        if (len < 1e-6) {
          const uu = Math.min(1 - NUDGE, Math.max(NUDGE, u));
          const vv = Math.min(1 - NUDGE, Math.max(NUDGE, v));
          evalPatch(controlPoints, patches, patch, uu, vv, scratch);
          nrm = cross(scratch.du, scratch.dv);
          len = Math.hypot(nrm[0], nrm[1], nrm[2]);
        }
        // A fully collapsed patch has no surface normal even after nudging.
        // Give it a finite fallback; its zero-area triangles still draw nothing.
        if (len < 1e-12) {
          nrm = [0, 1, 0];
          len = 1;
        }
        normals[vi * 3] = nrm[0] / len;
        normals[vi * 3 + 1] = nrm[1] / len;
        normals[vi * 3 + 2] = nrm[2] / len;
        vi++;
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = base + i * (n + 1) + j;
        const b = a + n + 1;
        indices[ii++] = a;
        indices[ii++] = b;
        indices[ii++] = a + 1;
        indices[ii++] = a + 1;
        indices[ii++] = b;
        indices[ii++] = b + 1;
      }
    }
  }
  return { positions, normals, indices };
}
