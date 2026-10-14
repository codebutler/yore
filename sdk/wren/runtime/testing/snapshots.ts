// Picture snapshots (`Snapshot.of(frame).matches(name)`): a frame drawn at
// 1× in the light theme, compared with the picture stored under its name.
// The store is the caller's — the IDE keeps each one as the project resource
// `snapshots/<name>.png`, a bun test a Map. Missing: the picture is written
// and the snapshot is new. Different: nothing is written; the caller reports
// the three images (stored, drawn, and where they differ) for review.

import type { Region } from "../../../platform/drawing/image-diff.ts";
import type { RasterImage, Rasterizer } from "../../../platform/drawing/raster.ts";
import { SNAPSHOT_PREFIX, checkSnapshotName, snapshotResourceName } from "../project-model.ts";
import type { SnapshotImage } from "./protocol.ts";

/** Where a run keeps its snapshots' pictures, by snapshot name. */
export interface SnapshotStore {
  /** The stored picture's PNG bytes, or null when there is none. */
  read(name: string): Promise<Uint8Array | null>;
  /** Store a NEW snapshot's picture (a difference is never written). A
   *  refusal throws; the test fails with its message. */
  write(name: string, png: Uint8Array): Promise<void>;
}

// The names live with the project's resources (project-model.ts), so the
// IDE reads and writes them without loading the rasterizer.
export { SNAPSHOT_PREFIX, checkSnapshotName, snapshotResourceName };

/** What comparing one snapshot found. */
export interface SnapshotOutcome {
  readonly status: "match" | "new" | "different";
  /** How many pixels differ (0 unless different with the same size). */
  readonly differing: number;
  /** The stored picture; null when there was none (new). */
  readonly expected: SnapshotImage | null;
  /** The picture drawn now. */
  readonly actual: SnapshotImage;
  /** Red where they differ; null unless different with the same size. */
  readonly diff: SnapshotImage | null;
  /** The changed areas (empty unless different with the same size). */
  readonly regions: readonly Region[];
}

/** Compare `image` with the picture `store` holds under `name`: none → it
 *  is written (`new`); the same pixels → `match`; else `different` (also
 *  when the sizes differ), with nothing written. */
export async function matchSnapshot(
  store: SnapshotStore,
  raster: Rasterizer,
  name: string,
  image: RasterImage,
): Promise<SnapshotOutcome> {
  const actual = await withPng(raster, image);
  const stored = await store.read(name);
  if (stored === null) {
    await store.write(name, actual.png);
    return { status: "new", differing: 0, expected: null, actual, diff: null, regions: [] };
  }
  const decoded = await raster.decodePng(stored);
  const expected: SnapshotImage = { ...decoded, png: stored };
  // The pixels are walked in the raster worker, off the page's thread.
  const compared = await raster.diff(decoded, image);
  if (compared === null)
    return { status: "different", differing: 0, expected, actual, diff: null, regions: [] };
  if (compared.differing === 0)
    return { status: "match", differing: 0, expected, actual, diff: null, regions: [] };
  return {
    status: "different",
    differing: compared.differing,
    expected,
    actual,
    diff: await withPng(raster, compared.diff),
    regions: compared.regions,
  };
}

async function withPng(raster: Rasterizer, image: RasterImage): Promise<SnapshotImage> {
  const { width, height, rgba } = image;
  return { width, height, rgba, png: await raster.encodePng(image) };
}
