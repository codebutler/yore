import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Tray icon while any sync share is configured. Click → status window.

import { Menu } from "../../sdk/gui/toolkit.ts";
import {
  add as addTray,
  update as updateTray,
  remove as removeTray,
  has as hasTray,
  onClick as onTrayClick,
  onContextMenu as onTrayContextMenu,
} from "../../sdk/system/tray.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { statusProp, type TransferRow } from "../../sdk/system/sync/internal/status.ts";
import { openSyncStatus } from "./sync-status.ts";
import { listShares } from "../../sdk/system/sync/internal/store.ts";

const TRAY_ID = "folder-sync";

function labelFor(transfers: TransferRow[], shareCount: number, conflicts: number): string {
  const active = transfers.filter((t) => t.status === "active");
  if (active.length) return `Sync — ${String(active.length)} transferring`;
  if (conflicts) return `Sync — ${String(conflicts)} conflict${conflicts === 1 ? "" : "s"}`;
  if (shareCount) return `Sync — ${String(shareCount)} folder${shareCount === 1 ? "" : "s"}`;
  return "Sync";
}

function apply() {
  const snap = statusProp.get();
  const shareCount = snap.shares.length;
  const conflicts = snap.conflicts.length;
  const active = snap.transfers.filter((t) => t.status === "active").length;

  if (!snap.enabled && shareCount === 0) {
    if (hasTray(TRAY_ID)) removeTray(TRAY_ID);
    return;
  }

  const label = labelFor(snap.transfers, shareCount, conflicts);
  const attention = conflicts > 0 || active > 0;
  if (!hasTray(TRAY_ID)) {
    addTray({
      id: TRAY_ID,
      icon: "px-sync",
      label,
      attention,
    });
    onTrayClick(TRAY_ID, () => {
      void openSyncStatus();
    });
    onTrayContextMenu(TRAY_ID, (e) => {
      openContextMenu(
        e.x,
        e.y,
        new Menu().replaceItems([
          new Menu("Open Sync Status").onClick(() => void openSyncStatus()),
          new Menu("Sync Settings…").onClick(() => {
            void import("../../sdk/system/apps.ts").then(({ openApp }) => openApp("settings-sync"));
          }),
        ]),
        desktopEnvironment(),
      );
    });
  } else {
    updateTray(TRAY_ID, { label, attention, icon: "px-sync" });
  }
}

let unsub: (() => void) | null = null;

export function start(): Promise<void> {
  syncTray.start();
  return Promise.resolve();
}

export function stop(): void {
  syncTray.stop();
}

export const syncTray = {
  start() {
    if (unsub) return;
    unsub = statusProp.on(() => {
      apply();
    });
    apply();
  },
  stop() {
    if (unsub) {
      unsub();
      unsub = null;
    }
    if (hasTray(TRAY_ID)) removeTray(TRAY_ID);
  },
  async refresh() {
    const shares = await listShares();
    statusProp.set({
      ...statusProp.get(),
      enabled: shares.length > 0,
    });
    apply();
  },
};
