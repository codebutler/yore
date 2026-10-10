/** Closed triangle-mesh scene. Coordinates are right-handed, Y up; the
 * camera looks toward the origin down -Z. Angles are radians, RGB is 0…1. */
export interface MeshGeometry {
  readonly positions: readonly number[];
  readonly normals: readonly number[];
  readonly indices: readonly number[];
}

export interface MeshScene {
  readonly geometry: MeshGeometry | BezierGeometry | { readonly obj: string };
  readonly color: readonly [number, number, number];
  readonly yaw: number;
  readonly pitch: number;
  readonly spin: number;
  readonly distance: number;
}

export const EMPTY_MESH: MeshGeometry = { positions: [], normals: [], indices: [] };

export function validateMesh(geometry: MeshGeometry): void {
  const { positions, normals, indices } = geometry;
  if (positions.length % 3 || normals.length !== positions.length || indices.length % 3)
    throw new Error("MeshView: expected xyz positions, matching normals and triangle indices");
  const vertices = positions.length / 3;
  if (vertices > 65536 || indices.length > 1000000)
    throw new Error("MeshView: mesh exceeds 65536 vertices or 1000000 indices");
  if (!positions.every(Number.isFinite) || !normals.every(Number.isFinite))
    throw new Error("MeshView: positions and normals must be finite");
  if (!indices.every((i) => Number.isInteger(i) && i >= 0 && i < vertices))
    throw new Error("MeshView: index outside the vertex array");
}

/** One-based control-point indices, sixteen per bicubic patch. */
export interface BezierGeometry {
  readonly controlPoints: readonly number[];
  readonly patches: readonly number[];
  readonly segments: number;
}

export function validatePatches(geometry: BezierGeometry): void {
  const { controlPoints, patches, segments } = geometry;
  if (
    controlPoints.length % 3 ||
    patches.length % 16 ||
    !Number.isInteger(segments) ||
    segments < 1 ||
    segments > 40
  )
    throw new Error(
      "MeshView: expected xyz control points, sixteen indices per patch and 1…40 segments",
    );
  if ((patches.length / 16) * (segments + 1) ** 2 > 65536)
    throw new Error("MeshView: patches exceed 65536 vertices");
  if (
    !controlPoints.every(Number.isFinite) ||
    !patches.every((i) => Number.isInteger(i) && i >= 1 && i <= controlPoints.length / 3)
  )
    throw new Error("MeshView: invalid control points or one-based patch indices");
}
