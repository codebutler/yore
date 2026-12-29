// What sync says as it goes on, for TypeScript views: the state of each path
// (Wrench's New Project list badges files with it), and that something about
// the shares changed (Settings ▸ Sync). A script reads the same through
// Sync.pathState and Sync.shares.

import { statusProp } from "./internal/status.ts";

export { getSyncStatus, subscribeSyncStatus } from "./internal/status.ts";
export type { PathSyncState } from "./internal/status.ts";

/** Calls `changed` when what `shares()` or `devices()` answers may be new. */
export function watchShares(changed: () => void): () => void {
  let known: unknown[] | null = null;
  const stop = statusProp.on(({ shares, devices }) => {
    const now = [shares, devices];
    const isNew = known !== null && now.some((each, at) => each !== known?.[at]);
    known = now;
    if (isNew) changed();
  });
  return () => {
    stop();
  };
}
