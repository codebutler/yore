import { requiredValue as checkedInvariant } from "../required-value.ts";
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
    throw new Error(`OBJ line ${String(line)}: ${message}`);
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
    const [op, ...words] = checkedInvariant(raw.split("#", 1)[0], 'required raw.split("#", 1)[0]')
      .trim()
      .split(/\s+/);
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
        const v = index(checkedInvariant(refs[0], "required refs[0]"), vertices.length);
        if (refs[1]) index(refs[1], textureCount);
        const n = refs[2] ? index(refs[2], supplied.length) : null;
        const key = `${String(v)}/${n === null ? (smooth === "off" ? `face:${String(face)}` : `smooth:${smooth}`) : `n${String(n)}`}`;
        let id = mapped.get(key);
        if (id === undefined) {
          id = positions.length / 3;
          if (id >= 65536) fail("mesh exceeds 65536 vertices");
          mapped.set(key, id);
          positions.push(...checkedInvariant(vertices[v], "required vertices[v]"));
          normals.push(
            ...(n === null ? [0, 0, 0] : checkedInvariant(supplied[n], "required supplied[n]")),
          );
          if (n === null) generated.add(id);
        }
        return id;
      });
      for (let c = 1; c < corners.length - 1; c++) {
        const tri = [
          checkedInvariant(corners[0], "required corners[0]"),
          checkedInvariant(corners[c], "required corners[c]"),
          checkedInvariant(corners[c + 1], "required corners[c + 1]"),
        ];
        if (indices.length + 3 > 1000000) fail("too many triangles");
        indices.push(...tri);
        const [a, b, c0] = tri.map((i) => positions.slice(i * 3, i * 3 + 3));
        const u = checkedInvariant(b, "required b").map(
            (n, i) => n - checkedInvariant(checkedInvariant(a, "required a")[i], "required a[i]"),
          ),
          v = checkedInvariant(c0, "required c0").map(
            (n, i) => n - checkedInvariant(checkedInvariant(a, "required a")[i], "required a[i]"),
          );
        const normal = [
          checkedInvariant(u[1], "required u[1]") * checkedInvariant(v[2], "required v[2]") -
            checkedInvariant(u[2], "required u[2]") * checkedInvariant(v[1], "required v[1]"),
          checkedInvariant(u[2], "required u[2]") * checkedInvariant(v[0], "required v[0]") -
            checkedInvariant(u[0], "required u[0]") * checkedInvariant(v[2], "required v[2]"),
          checkedInvariant(u[0], "required u[0]") * checkedInvariant(v[1], "required v[1]") -
            checkedInvariant(u[1], "required u[1]") * checkedInvariant(v[0], "required v[0]"),
        ];
        for (const id of tri)
          if (generated.has(id))
            for (let k = 0; k < 3; k++)
              normals[id * 3 + k] =
                checkedInvariant(normals[id * 3 + k], "required normals[id * 3 + k]") +
                checkedInvariant(normal[k], "required normal[k]");
      }
    } else if (!["o", "g", "mtllib", "usemtl"].includes(op))
      fail(`unsupported statement ${op}; export a polygon mesh`);
  }
  if (!indices.length) throw new Error("OBJ contains no polygon faces");
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(
      checkedInvariant(normals[i], "required normals[i]"),
      checkedInvariant(normals[i + 1], "required normals[i + 1]"),
      checkedInvariant(normals[i + 2], "required normals[i + 2]"),
    );
    if (length)
      for (let k = 0; k < 3; k++)
        normals[i + k] = checkedInvariant(normals[i + k], "required normals[i + k]") / length;
    else normals[i + 1] = 1;
  }
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    low[k] = Math.min(
      checkedInvariant(low[k], "required low[k]"),
      checkedInvariant(positions[i], "required positions[i]"),
    );
    high[k] = Math.max(
      checkedInvariant(high[k], "required high[k]"),
      checkedInvariant(positions[i], "required positions[i]"),
    );
  }
  const center = low.map((n, k) => (n + checkedInvariant(high[k], "required high[k]")) / 2);
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3)
    radius = Math.max(
      radius,
      Math.hypot(
        ...positions
          .slice(i, i + 3)
          .map((n, k) => n - checkedInvariant(center[k], "required center[k]")),
      ),
    );
  for (let i = 0; i < positions.length; i++)
    positions[i] =
      (checkedInvariant(positions[i], "required positions[i]") -
        checkedInvariant(center[i % 3], "required center[i % 3]")) *
      (radius ? 3 / radius : 1);
  const mesh = { positions, normals, indices };
  validateMesh(mesh);
  return mesh;
}
