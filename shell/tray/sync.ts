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
import {
  statusProp,
  type ShareStatusView,
  type TransferRow,
} from "../../sdk/system/sync/internal/status.ts";
import { stopWords } from "../../sdk/system/sync/internal/stop-words.ts";
import { notify, type Notification } from "../../sdk/system/notify.ts";
import { openSyncStatus } from "./sync-status.ts";
import { listShares } from "../../sdk/system/sync/internal/store.ts";

const TRAY_ID = "folder-sync";

export function syncTrayState(
  transfers: readonly TransferRow[],
  shares: readonly ShareStatusView[],
  conflicts: number,
): { label: string; icon: string; attention: boolean } {
  const stops = shares.filter((s) => !s.paused && s.stopped);
  if (stops.length) {
    return {
      label:
        stops.length === 1
          ? `Sync — “${stops[0]?.name ?? ""}” stopped`
          : `Sync — ${String(stops.length)} folders stopped`,
      icon: "px-sync",
      attention: true,
    };
  }
  const held = shares.find((s) => !s.paused && s.letOut);
  if (held) return { label: `Sync — “${held.name}” asks`, icon: "px-sync", attention: true };
  const active = transfers.filter((t) => t.status === "active");
  if (active.length) {
    return {
      label: `Sync — ${String(active.length)} transferring`,
      icon: "px-sync",
      attention: true,
    };
  }
  if (conflicts > 0) {
    return {
      label: `Sync — ${String(conflicts)} conflict${conflicts === 1 ? "" : "s"}`,
      icon: "px-sync",
      attention: true,
    };
  }
  if (!shares.length) {
    return { label: "Sync", icon: "px-sync", attention: false };
  }
  const activeShares = shares.filter((s) => !s.paused);
  if (!activeShares.length) {
    return { label: "Sync — Paused", icon: "px-sync", attention: false };
  }
  const onlinePeers = new Set<string>();
  let anySynced = false;
  for (const s of activeShares) {
    if (s.lastSyncAt !== null) anySynced = true;
    for (const p of s.peers) {
      if (p.online) onlinePeers.add(p.deviceId ? `${p.pubkey}:${p.deviceId}` : p.pubkey);
    }
  }
  const folderCount = activeShares.length;
  const folderWord = `${String(folderCount)} folder${folderCount === 1 ? "" : "s"}`;
  if (onlinePeers.size > 0) {
    const peerCount = onlinePeers.size;
    const peerWord = `${String(peerCount)} peer${peerCount === 1 ? "" : "s"}`;
    return {
      label: `Sync — Up to date (${folderWord}, ${peerWord})`,
      icon: "px-sync",
      attention: false,
    };
  }
  if (anySynced) {
    return {
      label: `Sync — Up to date (${folderWord})`,
      icon: "px-sync",
      attention: false,
    };
  }
  return {
    label: `Sync — Waiting for peers (${folderWord})`,
    icon: "px-sync",
    attention: false,
  };
}

/** The shares that ask something, by what they ask. */
const asking = new Map<string, Notification>();

/** Says once that a share waits for an answer. A drive somebody took along is
 *  told by the icon alone. */
function askForAnswers(shares: readonly ShareStatusView[]): void {
  const now = new Set<string>();
  for (const { id, name, paused, role, stopped } of shares) {
    // A folder that is only not there has no files to ask about.
    if (paused || !stopped?.files) continue;
    const key = [id, stopped.why, stopped.from ?? ""].join(" ");
    now.add(key);
    if (asking.has(key)) continue;
    asking.set(
      key,
      notify(
        stopWords(stopped, role).text,
        { title: `“${name}” stopped syncing`, timeout: 0, actions: ["Show…"] },
        () => void openSyncStatus(),
      ),
    );
  }
  for (const [key, note] of asking) {
    if (now.has(key)) continue;
    note.dismiss();
    asking.delete(key);
  }
}

function apply() {
  const snap = statusProp.get();
  askForAnswers(snap.shares);
  const shareCount = snap.shares.length;
  const conflicts = snap.conflicts.length;

  if (!snap.enabled && shareCount === 0) {
    if (hasTray(TRAY_ID)) removeTray(TRAY_ID);
    return;
  }

  const { label, icon, attention } = syncTrayState(snap.transfers, snap.shares, conflicts);
  if (!hasTray(TRAY_ID)) {
    addTray({
      id: TRAY_ID,
      icon,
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
    updateTray(TRAY_ID, { label, attention, icon });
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
    askForAnswers([]);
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
