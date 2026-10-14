// Picture snapshots (`Snapshot.of(frame).matches(name)`): a frame drawn at
// 1× in the light theme, compared with the picture stored under its name.
// The store is the caller's — the IDE keeps each one as the project resource
// `snapshots/<name>.png`, a bun test a Map. Missing: the picture is written
// and the snapshot is new. Different: nothing is written; the caller reports
// the three images (stored, drawn, and where they differ) for review.

import { diffImages, type RasterImage, type Rasterizer } from "../../../platform/drawing/raster.ts";
import { SNAPSHOT_PREFIX } from "../project-model.ts";
import type { SnapshotImage } from "./protocol.ts";

/** Where a run keeps its snapshots' pictures, by snapshot name. */
export interface SnapshotStore {
  /** The stored picture's PNG bytes, or null when there is none. */
  read(name: string): Promise<Uint8Array | null>;
  /** Store a NEW snapshot's picture (a difference is never written). A
   *  refusal throws; the test fails with its message. */
  write(name: string, png: Uint8Array): Promise<void>;
}

/** The project resources that hold snapshots start with this. */
export { SNAPSHOT_PREFIX };

/** `name`, when it can be a file name (no slash, no backslash, not `.` or
 *  `..`, no control character, not empty); throws otherwise. */
export function checkSnapshotName(name: string): string {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/]/.test(name) ||
    [...name].some((char) => char.charCodeAt(0) < 32)
  )
    throw new Error(`Snapshot names are file names: ${JSON.stringify(name)} is not one.`);
  return name;
}

/** The project resource that holds snapshot `name`'s picture. */
export function snapshotResourceName(name: string): string {
  return `${SNAPSHOT_PREFIX}${checkSnapshotName(name)}.png`;
}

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
    return { status: "new", differing: 0, expected: null, actual, diff: null };
  }
  const decoded = await raster.decodePng(stored);
  const expected: SnapshotImage = { ...decoded, png: stored };
  const compared = diffImages(decoded, image);
  if (compared === null) return { status: "different", differing: 0, expected, actual, diff: null };
  if (compared.differing === 0)
    return { status: "match", differing: 0, expected, actual, diff: null };
  return {
    status: "different",
    differing: compared.differing,
    expected,
    actual,
    diff: await withPng(raster, compared.diff),
  };
}

async function withPng(raster: Rasterizer, image: RasterImage): Promise<SnapshotImage> {
  const { width, height, rgba } = image;
  return { width, height, rgba, png: await raster.encodePng(image) };
}
