// Singleton Sync Status window opened from the tray and Filer's "Sync status" menu item.

import { mountWindow } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import {
  clearConflicts as clearSyncConflicts,
  setSyncSharePaused,
  statusProp,
  type TransferRow,
  type ShareStatusView,
  type ConflictRow,
} from "../../sdk/system/sync/internal/status.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { dispatchUrl } from "../../sdk/system/urls.ts";
import { Filer } from "../../sdk/system/scripting/clients.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { Box, Button, foregroundColor as fg, Text } from "../../sdk/gui/toolkit.ts";

type Win = Awaited<ReturnType<typeof mountWindow>>;

let win: Win | null = null;
let winPromise: Promise<Win> | null = null;
let unsub: (() => void) | null = null;
let bodyEl: Box | null = null;
let notice = "";
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function fmtBytes(n: number): string {
  if (n < 1024) return `${String(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Encodes a VFS absolute path into a `file:///` URL that Filer reveals and selects. */
export function fileUrlForPath(absPath: string): string {
  const normalized = absPath.startsWith("/") ? absPath : `/${absPath}`;
  const encoded = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `file://${encoded}`;
}

export interface SyncStatusState {
  readonly transfers: readonly TransferRow[];
  readonly shares: readonly ShareStatusView[];
  readonly conflicts: readonly ConflictRow[];
  readonly notice?: string;
}

export interface SyncStatusActions {
  togglePause(share: ShareStatusView): void | Promise<void>;
  copyInvite(share: ShareStatusView): void | Promise<void>;
  openFolder(share: ShareStatusView): void | Promise<void>;
  revealConflict(conflict: ConflictRow): void | Promise<void>;
  clearConflicts(): void;
  openSettings(): void | Promise<void>;
}

function setNotice(message: string) {
  notice = message;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = message
    ? setTimeout(() => {
        notice = "";
        noticeTimer = null;
        paint();
      }, 3000)
    : null;
  paint();
}

export function renderSyncStatusBody(
  root: Box,
  state: SyncStatusState,
  actions: SyncStatusActions,
): void {
  const { transfers, shares, conflicts } = state;
  root.replaceChildren([]);
  root
    .flexCol()
    .gap(10)
    .padY(10)
    .padX(12)
    .font("VT323, monospace")
    .size(14)
    .minW(320)
    .overflowY("auto");

  const h = (text: string) => new Text().text(text).opacity(0.7).size(16);

  root.child(h("Transfers"));
  const active = transfers.filter(
    (t) => t.status === "active" || t.status === "done" || t.status === "error",
  );
  if (!active.length) {
    root.child(new Text().text("No transfers right now.").opacity(0.75));
  } else {
    for (const t of active.slice(0, 12)) {
      const arrow = t.direction === "upload" ? "↑" : "↓";
      const pct =
        t.bytesTotal > 0
          ? Math.round((t.bytesDone / t.bytesTotal) * 100)
          : t.status === "done"
            ? 100
            : 0;
      root.child(
        new Text()
          .text(
            `${arrow} ${t.path} — ${fmtBytes(t.bytesDone)}/${fmtBytes(t.bytesTotal)} (${String(pct)}%) · ${t.peerName}`,
          )
          .lineHeight(1.35),
      );
    }
  }

  root.child(h("Folders"));
  if (!shares.length) {
    root.child(new Text().text("No synced folders. Open Sync Settings to add one.").opacity(0.75));
  } else {
    for (const s of shares) {
      const statusText = s.paused
        ? "Paused"
        : s.peers.length
          ? `Peers: ${s.peers.map((p) => p.hostname).join(", ")}`
          : "Waiting for peers…";
      const block = new Box()
        .flexCol()
        .gap(4)
        .borderTop(fg(0.15))
        .padT(6)
        .child(new Text().text(`${s.name} → ${s.localRoot}`))
        .child(new Text().opacity(0.75).text(statusText));
      if (s.lastSyncAt) {
        block.child(
          new Text().opacity(0.65).text(`Last sync: ${new Date(s.lastSyncAt).toLocaleString()}`),
        );
      }
      block.child(
        new Box()
          .flexRow()
          .gap(6)
          .mT(2)
          .child(
            new Button(s.paused ? "Resume" : "Pause").tint().onClick(() => {
              void actions.togglePause(s);
            }),
          )
          .child(
            new Button("Copy invite").tint().onClick(() => {
              void actions.copyInvite(s);
            }),
          )
          .child(
            new Button("Open folder").tint().onClick(() => {
              void actions.openFolder(s);
            }),
          ),
      );
      root.child(block);
    }
  }

  if (conflicts.length) {
    root.child(
      new Box()
        .flexRow()
        .justify("between")
        .child(h("Conflicts"))
        .child(
          new Button("Clear").look("ghost").onClick(() => {
            actions.clearConflicts();
          }),
        ),
    );
    const conflictList = new Box().flexCol().gap(2);
    for (const c of conflicts.slice(0, 8)) {
      conflictList.child(
        new Button(`${c.path} (from ${c.peerHostname})`)
          .look("ghost")
          .textAlign("left")
          .tooltip("Reveal in Filer")
          .onClick(() => {
            void actions.revealConflict(c);
          }),
      );
    }
    root.child(conflictList);
  }

  if (state.notice) {
    root.child(new Text().opacity(0.75).size(13).text(state.notice));
  }

  root.child(
    new Box()
      .flexRow()
      .gap(8)
      .mT(4)
      .child(
        new Button("Sync Settings…").onClick(() => {
          void actions.openSettings();
        }),
      ),
  );
}

const defaultActions: SyncStatusActions = {
  async togglePause(share) {
    try {
      await setSyncSharePaused(share.id, !share.paused);
      setNotice(share.paused ? `Resumed “${share.name}”.` : `Paused “${share.name}”.`);
    } catch (e) {
      console.warn("[sync-status] pause toggle failed", e);
      setNotice("Could not update share.");
    }
  },
  async copyInvite(share) {
    try {
      await copyText(share.inviteUrl);
      setNotice("Invite link copied.");
    } catch (e) {
      console.warn("[sync-status] clipboard failed", e);
      setNotice("Clipboard unavailable.");
    }
  },
  async openFolder(share) {
    try {
      await Filer.openFolder({ path: share.localRoot });
    } catch (e) {
      console.warn("[sync-status] open folder failed", e);
      setNotice("Could not open folder.");
    }
  },
  async revealConflict(conflict) {
    try {
      await dispatchUrl(fileUrlForPath(conflict.absPath));
    } catch (e) {
      console.warn("[sync-status] reveal conflict failed", e);
      setNotice("Could not reveal file.");
    }
  },
  clearConflicts() {
    clearSyncConflicts();
  },
  async openSettings() {
    await openApp("settings-sync");
  },
};

function paint() {
  if (!bodyEl) return;
  const snap = statusProp.get();
  renderSyncStatusBody(
    bodyEl,
    {
      transfers: snap.transfers,
      shares: snap.shares,
      conflicts: snap.conflicts,
      notice,
    },
    defaultActions,
  );
}

async function ensureWin(): Promise<Win> {
  if (win) return win;
  if (winPromise) return winPromise;
  winPromise = (async () => {
    bodyEl = new Box();
    const w = await mountWindow({
      app: "folder-sync",
      title: "Sync Status",
      width: 420,
      height: 420,
      singleton: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noTaskButton: true,
      noResize: false,
      center: true,
      minimized: true,
      body: [bodyEl],
      onClose: (ww) => {
        hideWindowGroup(ww);
      },
    });
    w.setIcon("px-sync");
    paint();
    if (!unsub)
      unsub = statusProp.on(() => {
        paint();
      });
    win = w;
    return w;
  })();
  return winPromise;
}

export async function openSyncStatus(): Promise<Win> {
  const w = await ensureWin();
  paint();
  showWindowGroup(w);
  return w;
}
