// Headless mutations for Sync settings, over the public Sync service.

import {
  createShare,
  invite,
  joinShare,
  leaveShare,
  setSharePaused,
  shares,
  type SyncShare,
} from "../../sdk/system/sync.ts";

export type { SyncShare };

export async function loadShares(): Promise<SyncShare[]> {
  return shares();
}

export async function addShare(name: string, localRoot?: string): Promise<SyncShare> {
  return createShare(name, localRoot ? { localRoot } : {});
}

export async function joinWithLink(link: string): Promise<SyncShare> {
  return joinShare(link);
}

export async function removeShare(id: string): Promise<void> {
  return leaveShare(id);
}

export async function pauseShare(id: string, paused: boolean): Promise<void> {
  return setSharePaused(id, paused);
}

export async function linkFor(share: SyncShare): Promise<string> {
  return invite(share.id);
}
