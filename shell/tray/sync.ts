// The desktop's own sync icon: a click opens the Sync Status window.

import { openApp } from "../../sdk/system/apps.ts";
import { showSyncIcon } from "./sync-icon.ts";
import { openSyncStatus } from "./sync-status.ts";

let hide: (() => void) | null = null;

export function start(): Promise<void> {
  hide ??= showSyncIcon({
    open: () => void openSyncStatus(),
    settings: () => void openApp("settings-sync"),
  });
  return Promise.resolve();
}

export function stop(): void {
  hide?.();
  hide = null;
}
