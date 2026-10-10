// Wavefront polygon meshes. Parsing runs in the mesh worker, never on the UI thread.
// Geometry only: texture coordinates/material libraries are not rendered.
import { validateMesh, type MeshGeometry } from "./mesh-contract.ts";

export const MAX_OBJ_LENGTH = 8 * 1024 * 1024;

/** Read vertices, independent normals, smoothing groups and convex polygon faces.
 * Positive indices are one-based; negative indices are relative to the current list.
 * Center and fit the model into a radius-three sphere for a predictable camera. */
export function parseObj(source: string): MeshGeometry {
  if (source.length > MAX_OBJ_LENGTH) throw new Error("OBJ exceeds 8 MiB");
  const vertices: number[][] = [],
    supplied: number[][] = [];
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [];
  const mapped = new Map<string, number>();
  const generated = new Set<number>();
  let smooth = "off",
    face = 0,
    textureCount = 0,
    line = 0;
  const fail = (message: string): never => {
    throw new Error(`OBJ line ${line}: ${message}`);
  };
  const vector = (words: string[]) => {
    const xyz = words.slice(0, 3).map(Number);
    if (xyz.length !== 3 || !xyz.every(Number.isFinite)) fail("expected three finite coordinates");
    return xyz;
  };
  const index = (text: string, length: number): number => {
    if (!/^-?\d+$/.test(text)) return fail("invalid index");
    const n = Number(text),
      at = n < 0 ? length + n : n - 1;
    if (!Number.isSafeInteger(n) || n === 0 || at < 0 || at >= length) fail("index out of bounds");
    return at;
  };
  for (const raw of source.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    line++;
    const [op, ...words] = raw.split("#", 1)[0]!.trim().split(/\s+/);
    if (!op) continue;
    if (op === "v") {
      const xyz = vector(words);
      const w = words.length === 4 ? Number(words[3]) : 1;
      if (!Number.isFinite(w) || w === 0) fail("invalid homogeneous coordinate");
      vertices.push(xyz.map((n) => n / w));
    } else if (op === "vn") supplied.push(vector(words));
    else if (op === "vt") textureCount++;
    else if (op === "s") smooth = words[0] === "0" ? "off" : (words[0] ?? "off");
    else if (op === "f") {
      face++;
      if (words.length < 3) fail("a face needs at least three vertices");
      const corners = words.map((word) => {
        const refs = word.split("/");
        if (refs.length > 3) fail("invalid face vertex");
        const v = index(refs[0]!, vertices.length);
        if (refs[1]) index(refs[1], textureCount);
        const n = refs[2] ? index(refs[2], supplied.length) : null;
        const key = `${v}/${n === null ? (smooth === "off" ? `face:${face}` : `smooth:${smooth}`) : `n${n}`}`;
        let id = mapped.get(key);
        if (id === undefined) {
          id = positions.length / 3;
          if (id >= 65536) fail("mesh exceeds 65536 vertices");
          mapped.set(key, id);
          positions.push(...vertices[v]!);
          normals.push(...(n === null ? [0, 0, 0] : supplied[n]!));
          if (n === null) generated.add(id);
        }
        return id;
      });
      for (let c = 1; c < corners.length - 1; c++) {
        const tri = [corners[0]!, corners[c]!, corners[c + 1]!];
        if (indices.length + 3 > 1000000) fail("too many triangles");
        indices.push(...tri);
        const [a, b, c0] = tri.map((i) => positions.slice(i * 3, i * 3 + 3));
        const u = b!.map((n, i) => n - a![i]!),
          v = c0!.map((n, i) => n - a![i]!);
        const normal = [
          u[1]! * v[2]! - u[2]! * v[1]!,
          u[2]! * v[0]! - u[0]! * v[2]!,
          u[0]! * v[1]! - u[1]! * v[0]!,
        ];
        for (const id of tri)
          if (generated.has(id)) for (let k = 0; k < 3; k++) normals[id * 3 + k]! += normal[k]!;
      }
    } else if (!["o", "g", "mtllib", "usemtl"].includes(op))
      fail(`unsupported statement ${op}; export a polygon mesh`);
  }
  if (!indices.length) throw new Error("OBJ contains no polygon faces");
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!);
    if (length) for (let k = 0; k < 3; k++) normals[i + k]! /= length;
    else normals[i + 1] = 1;
  }
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    low[k] = Math.min(low[k]!, positions[i]!);
    high[k] = Math.max(high[k]!, positions[i]!);
  }
  const center = low.map((n, k) => (n + high[k]!) / 2);
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3)
    radius = Math.max(
      radius,
      Math.hypot(...positions.slice(i, i + 3).map((n, k) => n - center[k]!)),
    );
  for (let i = 0; i < positions.length; i++)
    positions[i] = (positions[i]! - center[i % 3]!) * (radius ? 3 / radius : 1);
  const mesh = { positions, normals, indices };
  validateMesh(mesh);
  return mesh;
}
