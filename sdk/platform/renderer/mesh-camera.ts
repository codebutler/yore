// MeshView's camera: one perspective projection and a turntable model-view,
// as column-major 4×4 matrices. Shared by the WebGL and software paths of
// mesh-worker.ts so both draw the same picture.
import type { MeshScene } from "./mesh-contract.ts";

/** Column-major 4×4 helpers — enough for one perspective camera + turntable. */
export function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

export function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) {
        const aValue = a[k * 4 + r];
        const bValue = b[c * 4 + k];
        if (aValue === undefined || bValue === undefined)
          throw new RangeError("Matrix multiplication index is out of range");
        s += aValue * bValue;
      }
      const index = c * 4 + r;
      if (index >= out.length) throw new RangeError("Matrix output index is out of range");
      out[index] = s;
    }
  }
  return out;
}

export function rotationX(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}
export function rotationY(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}
export function translation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

/** Upper-left 3×3 of a rotation-only modelview is its own normal matrix. */
export function normalMatrix(m: Float32Array): Float32Array {
  const indexes = [0, 1, 2, 4, 5, 6, 8, 9, 10];
  return new Float32Array(
    indexes.map((index) => {
      const value = m[index];
      if (value === undefined)
        throw new RangeError(`Normal matrix index ${String(index)} is out of range`);
      return value;
    }),
  );
}

/** The scene's camera for a drawing buffer of this aspect, with the
 *  turntable at `spin` radians. */
export function meshCamera(
  scene: Pick<MeshScene, "yaw" | "pitch" | "distance">,
  spin: number,
  aspect: number,
): { readonly modelView: Float32Array; readonly projection: Float32Array } {
  const projection = perspective(Math.PI / 5, aspect, 0.1, Math.max(40, scene.distance * 4));
  let modelView = translation(0, 0, -scene.distance);
  modelView = multiply(modelView, rotationX(scene.pitch));
  modelView = multiply(modelView, rotationY(spin + scene.yaw));
  return { modelView, projection };
}
