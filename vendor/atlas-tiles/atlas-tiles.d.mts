// Consumed ABI of entry.mjs, matching the pinned pmtiles 3.2.1,
// @mapbox/vector-tile 2.0.3 and pbf 4.0.1 producers (SOURCE.md).
interface Source {
  getKey(): string;
  getBytes(offset: number, length: number): Promise<{ data: ArrayBuffer }>;
}
interface Header {
  minZoom: number;
  maxZoom: number;
}
interface TileResponse {
  // The gzip fallback decoder returns bytes; uncompressed/browser paths return buffers.
  data: ArrayBuffer | Uint8Array<ArrayBuffer>;
  cacheControl?: string;
  expires?: string;
}
export class PMTiles {
  constructor(source: Source | string);
  getHeader(): Promise<Header>;
  getZxy(z: number, x: number, y: number): Promise<TileResponse | undefined>;
}
export class Pbf {
  constructor(buffer?: Uint8Array<ArrayBuffer> | ArrayBuffer);
}
interface VectorTileFeature {
  properties: Record<string, unknown>;
  toGeoJSON(
    x: number,
    y: number,
    z: number,
  ): {
    geometry: { type: string; coordinates: unknown };
  };
}
interface VectorTileLayer {
  length: number;
  feature(index: number): VectorTileFeature;
}
export class VectorTile {
  constructor(pbf: Pbf, end?: number);
  layers: Partial<Record<string, VectorTileLayer>>;
}
