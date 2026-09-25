// Headless mutations for Sync settings.

import {
  createShare,
  joinShare,
  leaveShare,
  listShares,
  inviteUrlFor,
  setSharePaused,
  type ShareRecord,
} from "../../../sdk/system/sync.ts";

export type { ShareRecord };

export async function loadShares(): Promise<ShareRecord[]> {
  return listShares();
}

export async function addShare(name: string, localRoot?: string): Promise<ShareRecord> {
  return createShare({ name, localRoot });
}

export async function joinWithLink(
  secret: string,
  hostPubkey: string,
  name?: string,
): Promise<ShareRecord> {
  return joinShare({ secret, hostPubkey, name });
}

export async function removeShare(id: string): Promise<void> {
  return leaveShare(id);
}

export async function pauseShare(id: string, paused: boolean): Promise<void> {
  return setSharePaused(id, paused);
}

export function linkFor(rec: ShareRecord): string {
  return inviteUrlFor(rec);
}
