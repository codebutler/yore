// The champagne-root package: Mac OS X 10.6.7, the system the Champagne app
// runs Snow Leopard programs on. It is a remote image like linux-debian: one
// 1.95 GB piece image (the fork's tools/browser/pack-image.mjs) read in place
// from the package host, each 256 KiB piece fetched when a program first
// reads it and kept in the origin-private file system, so a launch downloads
// only what it reads (about 80 MB for TextEdit) and later launches read
// locally. "Make Available Offline" fetches every piece.
//
// The channel pointer, <base>/latest.json:
//   { "version": "1", "image": { "url", "bytes", "sha256" },
//     "seed": "<url>", "hints": "<url>" }
// image is the piece image; seed is the first-launch overlay (the warm font
// and LaunchServices caches a launch would otherwise spend a minute
// building); hints lists the pieces the bundled programs read, fetched
// several at a time before the first launch. URLs are relative to the
// pointer. Each piece is a zlib stream whose checksum the launcher checks as
// it inflates it; the image's sha256 identifies the published file.

import type { PackageStatus } from "./status.ts";
import { withinLimit } from "./ask-host.ts";
import { isRecord } from "../../../std/record.ts";
import { pageOrigin } from "../../../platform/lifecycle.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { allowsImageOriginOverride } from "./linux-debian-channel.ts";

const PRODUCTION_ORIGIN = "https://yore.computer";
export const offlineVersionKey = "yore.champagne.root.offlineVersion";
export const launchedVersionKey = "yore.champagne.root.launchedVersion";
// The image (by its cache name) Make Available Offline completed: a later
// version that keeps the same image (a new seed or hints) is still offline.
export const offlineCacheKey = "yore.champagne.root.offlineCache";

export interface ChampagneRoot {
  readonly version: string;
  /** The piece image. */
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  /** The first-launch overlay bundle. */
  readonly seed: string | null;
  /** The pieces to fetch before a first launch. */
  readonly hints: string | null;
  /** The origin-private directory the image's pieces are kept in: named
   *  after the image's sha256, so a version that changes only the seed or
   *  the hints keeps the pieces already fetched. */
  readonly cache: string;
}

/** Why the system can't be used right now. */
export type ChampagneRootUnavailableReason = "unpublished" | "unreachable";

export class ChampagneRootUnavailableError extends Error {
  readonly reason: ChampagneRootUnavailableReason;
  constructor(reason: ChampagneRootUnavailableReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Where the channel lives. `localStorage["yore.champagne.rootBase"]` points a
 * local dev server or a PR preview at another one (a same-origin fixture such
 * as `/test-fixtures/champagne-root/`); production always reads its own.
 */
export function champagneRootBase(): string {
  const override = allowsImageOriginOverride(pageOrigin())
    ? readLocalStorage("yore.champagne.rootBase")
    : null;
  if (override) return override.endsWith("/") ? override : override + "/";
  const origin = PRODUCTION_ORIGIN;
  return (origin === pageOrigin() ? "" : origin) + "/packages/champagne-root/";
}

function optionalUrl(value: unknown, base: URL): string | null {
  return typeof value === "string" && value ? new URL(value, base).href : null;
}

export async function resolveChampagneRoot(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = withinLimit(),
): Promise<ChampagneRoot> {
  const base = new URL(champagneRootBase(), pageOrigin() || PRODUCTION_ORIGIN);
  const key = "yore.champagne.root.pointer." + base.href;
  let pointer: unknown;
  try {
    const response = await fetchImpl(new URL("latest.json", base).href, { cache: "no-store" });
    if (response.status === 404)
      throw new ChampagneRootUnavailableError("unpublished", "Mac OS X is not published yet");
    if (!response.ok) throw new Error("HTTP " + String(response.status));
    pointer = await response.json();
  } catch (error) {
    // A 404 means nothing is published; any other failure (offline, a server
    // error) falls back to the last good pointer, whose pieces may be cached.
    if (error instanceof ChampagneRootUnavailableError) throw error;
    const cached = readLocalStorage(key);
    if (!cached)
      throw new ChampagneRootUnavailableError(
        "unreachable",
        "Couldn't reach Mac OS X — " + (error instanceof Error ? error.message : String(error)),
      );
    pointer = JSON.parse(cached);
  }
  if (!isRecord(pointer)) throw new Error("Invalid Mac OS X pointer");
  const { version, image, seed, hints } = pointer;
  if (
    typeof version !== "string" ||
    !/^[\w.-]+$/.test(version) ||
    !isRecord(image) ||
    typeof image.url !== "string" ||
    typeof image.bytes !== "number" ||
    !Number.isSafeInteger(image.bytes) ||
    image.bytes <= 0 ||
    typeof image.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(image.sha256)
  )
    throw new Error("Invalid Mac OS X pointer");
  writeLocalStorage(key, JSON.stringify(pointer));
  return {
    version,
    url: new URL(image.url, base).href,
    bytes: image.bytes,
    sha256: image.sha256,
    seed: optionalUrl(seed, base),
    hints: optionalUrl(hints, base),
    cache: "champagne-root-" + image.sha256.slice(0, 16),
  };
}

/** Records that a launch used this version (its pieces are partly cached). */
export function markChampagneRootLaunched(version: string): void {
  writeLocalStorage(launchedVersionKey, version);
}

export async function champagneRootStatus(
  version?: number | string,
  fetchImpl?: typeof fetch,
): Promise<PackageStatus> {
  const offline = readLocalStorage(offlineVersionKey);
  if (offline) {
    let current = offline === version;
    if (!current && version !== undefined) {
      // Still current when the offered version keeps the image that was made offline.
      try {
        current =
          (await resolveChampagneRoot(fetchImpl)).cache === readLocalStorage(offlineCacheKey);
      } catch {
        current = false;
      }
    }
    return { state: current ? "current" : "stale", rec: { pkgVersion: offline } };
  }
  const { hasChampagneRootPieces } =
    await import("../../../platform/vendors/champagne/prefetch.ts");
  const partial = readLocalStorage(launchedVersionKey) || (await hasChampagneRootPieces());
  return { state: partial ? "partial" : "missing", rec: null };
}

export async function makeChampagneRootOffline(): Promise<void> {
  const { acquireResourceLock } = await import("../../locks.ts");
  const lock = await acquireResourceLock("yore.champagne.root");
  if (!lock) throw new Error("Quit Champagne first: it is reading Mac OS X");
  try {
    const { requestPersistence } = await import("../../storage.ts");
    const { notifyProgress } = await import("../../notify.ts");
    const { prefetchChampagneRoot, removeChampagneRootPieces } =
      await import("../../../platform/vendors/champagne/prefetch.ts");
    await requestPersistence();
    const root = await resolveChampagneRoot();
    const job = notifyProgress("Downloading Mac OS X for offline use", { title: "Champagne" });
    try {
      await prefetchChampagneRoot(root.url, root.cache, (value, max) => {
        job.update({ value, max });
      });
      writeLocalStorage(offlineVersionKey, root.version);
      writeLocalStorage(offlineCacheKey, root.cache);
      // Other versions go only once this one is complete: a failed download
      // leaves the copy that was offline before.
      await removeChampagneRootPieces(root.cache);
      job.done("Mac OS X is available offline");
    } catch (error) {
      job.done("The Mac OS X download failed");
      throw error;
    }
  } finally {
    await lock.release();
  }
}

export async function removeChampagneRoot(): Promise<void> {
  const { acquireResourceLock } = await import("../../locks.ts");
  const lock = await acquireResourceLock("yore.champagne.root");
  if (!lock) throw new Error("Quit Champagne first: it is reading Mac OS X");
  try {
    const { removeChampagneRootPieces } =
      await import("../../../platform/vendors/champagne/prefetch.ts");
    await removeChampagneRootPieces();
    removeLocalStorage(offlineVersionKey);
    removeLocalStorage(offlineCacheKey);
    removeLocalStorage(launchedVersionKey);
  } finally {
    await lock.release();
  }
}

/** Deletes the piece caches of images other than `keep` (an older version's,
 *  left behind once a launch uses a newer image). Call it while holding the
 *  "yore.champagne.root" lock, as a session does. */
export async function pruneChampagneRootCaches(keep: string): Promise<void> {
  const { removeChampagneRootPieces } =
    await import("../../../platform/vendors/champagne/prefetch.ts");
  await removeChampagneRootPieces(keep);
}
