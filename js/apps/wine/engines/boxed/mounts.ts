// mounts.ts — BoxedWine drive / overlay path helpers (Phase 2 product goal).
// Strategy A: exe-folder → C:\, `/Home` → Z:\, writable overlay under
// `/Home/Library/Wine/Boxed/<instance>/`. Pure leaf — no VFS I/O here; the
// driver/worker wires SyncVfs once the guest FS zip supports live mounts.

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
