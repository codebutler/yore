// mounts.ts — BoxedWine drive / overlay path helpers (Phase 2 product goal).
// Strategy A: exe-folder → C:\, `/Home` → Z:\, writable overlay under
// `/Home/Library/Wine/Boxed/<instance>/`. Path helpers are pure; ensure*
// functions touch VFS so the overlay exists before the worker boots.
// Live SyncVfs wiring: host creates futex SABs (see boxed-driver); guest Wine
// sees Z: once a FS zip / yorevfs bridge maps `/mnt/yore` → SyncVfs (BUILD notes).

/** Per-instance overlay root (user-writable). */
export function boxedOverlayRoot(instanceKey: string): string {
  const id = String(instanceKey || "default").replace(/[^a-zA-Z0-9._:-]+/g, "_");
  return `/Home/Library/Wine/Boxed/${id}`;
}

/** Suggested guest drive map for a launch. */
export interface BoxedDriveMap {
  /** Host path mounted as guest C:\ (exe folder or package workdir). */
  cDriveHost: string | null;
  /** Host path mounted as guest Z:\ (always /Home when available). */
  zDriveHost: string;
  /** Writable overlay for Wine prefix mutations. */
  overlayHost: string;
}

export function boxedDriveMap(opts: {
  instanceKey: string;
  exeDirHost?: string | null;
}): BoxedDriveMap {
  return {
    cDriveHost: opts.exeDirHost ?? null,
    zDriveHost: "/Home",
    overlayHost: boxedOverlayRoot(opts.instanceKey),
  };
}

/**
 * Ensure the per-instance overlay directory tree exists under /Home.
 * Idempotent. Used before boot so SyncVfs / writeback have a home.
 */
export async function ensureBoxedOverlay(instanceKey: string): Promise<string> {
  const root = boxedOverlayRoot(instanceKey);
  const vfs = await import("../../../../vfs/index.ts");
  const parts = root.split("/").filter(Boolean);
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    try {
      await vfs.mkdir(cur);
    } catch {
      /* exists or EROFS on a parent — continue */
    }
  }
  return root;
}

/** Soft cap: refuse a second BoxedWine instance when one is already hot
 *  (Phase 3 multi-instance memory policy). Override with
 *  localStorage["yore.wine.boxedAllowMulti"]="1". */
export const BOXED_MAX_CONCURRENT = 1;

export function boxedMultiAllowed(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("yore.wine.boxedAllowMulti") === "1";
  } catch {
    return false;
  }
}

/** Optional vendor/ URL basename override (experiments / e2e). When null,
 *  the driver loads the shipping FS via ensurePackageBlob("boxedwine-fs"). */
export function boxedRootZipOverride(): string | null {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    const v = ls?.getItem("yore.wine.boxedRootZip");
    if (v && /^[\w.-]+\.zip$/i.test(v)) return v;
  } catch {
    /* ignore */
  }
  return null;
}

/** Package id for the Wine 11 + wineyore.drv root FS on R2 (pc-packages). */
export const BOXEDWINE_FS_PKG = "boxedwine-fs";

/**
 * Resolve root FS bytes for BoxedWine boot. Production path is the
 * disc-package channel (Setup wizard → /Home/Library/Discs/boxedwine-fs.iso).
 * Callers that already have bytes (e2e) pass them via bootOpts instead.
 */
export async function ensureBoxedwineRootBytes(): Promise<Uint8Array> {
  const { ensurePackageBlob } = await import("../../../../packages/install.ts");
  const blob = await ensurePackageBlob(BOXEDWINE_FS_PKG);
  return new Uint8Array(await blob.arrayBuffer());
}
