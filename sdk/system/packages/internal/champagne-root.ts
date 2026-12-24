// The champagne-root package: Mac OS X 10.6.7, the system the Champagne app
// runs Snow Leopard programs on. It is a remote image like linux-debian: one
// 1.95 GB piece image (the fork's tools/browser/pack-image.mjs) read in place
// from the package host, each 256 KiB piece fetched when a program first
// reads it and kept in the origin-private file system, so a launch downloads
// only what it reads (about 80 MB for TextEdit) and later launches read
// locally. "Make Available Offline" fetches every piece. Its channel is
// champagne-root-channel.ts.

import type { PackageStatus } from "./status.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { resolveChampagneRoot } from "./champagne-root-channel.ts";

export * from "./champagne-root-channel.ts";

export const offlineVersionKey = "yore.champagne.root.offlineVersion";
export const launchedVersionKey = "yore.champagne.root.launchedVersion";
// The image (by its cache name) Make Available Offline completed: a later
// version that keeps the same image (a new seed or hints) is still offline.
export const offlineCacheKey = "yore.champagne.root.offlineCache";

/** Records that a launch used this version (its pieces are partly cached). */
export function markChampagneRootLaunched(version: string): void {
  writeLocalStorage(launchedVersionKey, version);
}

export async function champagneRootStatus(version?: number | string): Promise<PackageStatus> {
  const offline = readLocalStorage(offlineVersionKey);
  if (offline) {
    let current = offline === version;
    if (!current && version !== undefined) {
      // Still current when the offered version keeps the image that was made offline.
      try {
        current = (await resolveChampagneRoot()).cache === readLocalStorage(offlineCacheKey);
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
