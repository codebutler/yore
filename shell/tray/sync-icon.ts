// The tray icon of folder sync, there while any folder is synced: what it is
// doing, and the questions that wait. Where it leads is its host's.

import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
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

const TRAY_ID = "folder-sync";

export interface SyncIconOptions {
  /** Opens what a click on the icon, or on a notice, shows. */
  readonly open: () => void;
  /** Opens the settings, where that is something else. */
  readonly settings?: () => void;
}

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
function askForAnswers(shares: readonly ShareStatusView[], show: () => void): void {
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
        show,
      ),
    );
  }
  for (const [key, note] of asking) {
    if (now.has(key)) continue;
    note.dismiss();
    asking.delete(key);
  }
}

function apply({ open, settings }: SyncIconOptions) {
  const snap = statusProp.get();
  askForAnswers(snap.shares, open);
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
    onTrayClick(TRAY_ID, open);
    onTrayContextMenu(TRAY_ID, (e) => {
      openContextMenu(
        e.x,
        e.y,
        new Menu().replaceItems([
          ...(settings ? [new Menu("Open Sync Status").onClick(open)] : []),
          new Menu("Sync Settings…").onClick(settings ?? open),
        ]),
        desktopEnvironment(),
      );
    });
  } else {
    updateTray(TRAY_ID, { label, attention, icon });
  }
}

/** Shows the icon while there is anything to show, until released. */
export function showSyncIcon(options: SyncIconOptions): () => void {
  const stop = statusProp.on(() => {
    apply(options);
  });
  apply(options);
  return () => {
    stop();
    askForAnswers([], options.open);
    if (hasTray(TRAY_ID)) removeTray(TRAY_ID);
  };
}
