// Headless mutations for Sync settings, over the public Sync service.

import {
  createShare,
  devices,
  invite,
  joinFromDevice,
  joinShare,
  leaveShare,
  setShareOfflineRelay,
  setSharePaused,
  shares,
  type SyncDevice,
  type SyncShare,
} from "../../sdk/system/sync.ts";
import { JOINED_SHARE_NAME, newShareRoot } from "../../sdk/system/sync/roots.ts";

export type { SyncDevice, SyncShare };

export async function loadShares(): Promise<SyncShare[]> {
  return shares();
}

export async function loadDevices(): Promise<SyncDevice[]> {
  try {
    return await devices();
  } catch {
    return [];
  }
}

export async function addShare(name: string, localRoot?: string): Promise<SyncShare> {
  return createShare(name, localRoot ? { localRoot } : {});
}

export async function joinWithLink(link: string, localRoot?: string): Promise<SyncShare> {
  return joinShare(link, localRoot ? { localRoot } : {});
}

/** The folder a share joined by link would get now. */
export async function folderForJoin(): Promise<string> {
  const roots = (await shares()).map((share) => share.localRoot);
  return newShareRoot(JOINED_SHARE_NAME, roots);
}

export async function syncDeviceFolder(
  deviceId: string,
  roomId: string,
  localRoot?: string,
): Promise<SyncShare> {
  return joinFromDevice(deviceId, roomId, localRoot ? { localRoot } : {});
}

export async function removeShare(id: string): Promise<void> {
  return leaveShare(id);
}

export async function pauseShare(id: string, paused: boolean): Promise<void> {
  return setSharePaused(id, paused);
}

export async function toggleOfflineRelay(id: string, enabled: boolean): Promise<void> {
  return setShareOfflineRelay(id, enabled);
}

export async function linkFor(share: SyncShare, opts?: { readOnly?: boolean }): Promise<string> {
  return invite(share.id, opts?.readOnly ? { readOnly: true } : {});
}
