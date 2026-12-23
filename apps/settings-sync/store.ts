// Headless mutations for Sync settings, over the public Sync service.

import {
  answer,
  createShare,
  devices,
  invite,
  joinFromDevice,
  joinShare,
  leaveShare,
  moveShare,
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

/** Why a folder could not be shared or joined: the failures the user can do
 *  something about, by code. */
const REASONS: Readonly<Record<string, string>> = {
  EEXIST: "The folder on this computer is in another synced folder, or holds one.",
  EACCES: "The folder on this computer cannot be used for syncing.",
  EROFS: "The folder on this computer cannot be written to.",
  ENOSPC: "There is not enough space on this computer.",
};

/** `what` went wrong, followed by why when that is known. */
export function failureText(what: string, error: unknown): string {
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  const reason = Object.hasOwn(REASONS, code) ? REASONS[code] : undefined;
  return reason ? `${what} ${reason}` : what;
}

export async function removeShare(id: string): Promise<void> {
  return leaveShare(id);
}

export async function pauseShare(id: string, paused: boolean): Promise<void> {
  return setSharePaused(id, paused);
}

/** Says what the user answered to what the share asks. */
export async function answerShare(share: SyncShare, answerId: string): Promise<void> {
  if (share.question) await answer(share.id, share.question.id, answerId);
}

export async function putShareIn(id: string, folder: string): Promise<void> {
  return moveShare(id, folder);
}

export async function toggleOfflineRelay(id: string, enabled: boolean): Promise<void> {
  return setShareOfflineRelay(id, enabled);
}

export async function linkFor(share: SyncShare, opts?: { readOnly?: boolean }): Promise<string> {
  return invite(share.id, opts?.readOnly ? { readOnly: true } : {});
}
