// Type sibling for the four exports in entry.mjs, matching the pinned
// polygon-clipping 0.15.7 dist/polygon-clipping.d.ts geometry ABI.
export type Pair = [number, number];
export type Ring = Pair[];
export type Polygon = Ring[];
export type MultiPolygon = Polygon[];
export type Geometry = Polygon | MultiPolygon;
export function intersection(geometry: Geometry, ...geometries: Geometry[]): MultiPolygon;
export function xor(geometry: Geometry, ...geometries: Geometry[]): MultiPolygon;
export function union(geometry: Geometry, ...geometries: Geometry[]): MultiPolygon;
export function difference(subject: Geometry, ...clips: Geometry[]): MultiPolygon;
