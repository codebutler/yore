// Singleton Sync Status window opened from the tray and Filer's "Sync status" menu item.

import { mountWindow } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import {
  LET_OUT_LABEL,
  letOutWords,
  problemWords,
  stopWords,
} from "../../sdk/system/sync/internal/stop-words.ts";
import {
  agreeToSyncList,
  answerSyncShareStop,
  clearConflicts as clearSyncConflicts,
  joinSyncShareFromDevice,
  setSyncShareOfflineRelay,
  setSyncSharePaused,
  statusProp,
  type AccountDeviceView,
  type TransferRow,
  type ShareStatusView,
  type ConflictRow,
  type StopAnswer,
} from "../../sdk/system/sync/internal/status.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { dispatchUrl, fileUrlForPath } from "../../sdk/system/urls.ts";
import { Filer } from "../../sdk/system/scripting/clients.ts";
import { openApp } from "../../sdk/system/apps.ts";
import {
  Box,
  Button,
  foregroundColor as fg,
  Text,
  warningColor as warn,
} from "../../sdk/gui/toolkit.ts";
import { dateTimeText } from "../../sdk/system/time-format.ts";

type Win = Awaited<ReturnType<typeof mountWindow>>;

let win: Win | null = null;
let winPromise: Promise<Win> | null = null;
let unsub: (() => void) | null = null;
let bodyEl: Box | null = null;
let notice = "";
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

/** How many files that are not in step are named for a folder. */
const PROBLEMS_SHOWN = 8;

function fmtBytes(n: number): string {
  if (n < 1024) return `${String(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export interface SyncStatusState {
  readonly transfers: readonly TransferRow[];
  readonly shares: readonly ShareStatusView[];
  readonly conflicts: readonly ConflictRow[];
  readonly devices?: readonly AccountDeviceView[];
  readonly notice?: string;
}

export interface SyncStatusActions {
  togglePause(share: ShareStatusView): void | Promise<void>;
  copyInvite(share: ShareStatusView): void | Promise<void>;
  copyReadOnlyInvite?(share: ShareStatusView): void | Promise<void>;
  toggleOfflineRelay?(share: ShareStatusView): void | Promise<void>;
  answerStop?(share: ShareStatusView, answer: StopAnswer): void | Promise<void>;
  agreeToList?(share: ShareStatusView): void | Promise<void>;
  openFolder(share: ShareStatusView): void | Promise<void>;
  syncFromDevice?(deviceId: string, roomId: string): void | Promise<void>;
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

function formatPeerLabel(p: ShareStatusView["peers"][number]): string {
  const tags: string[] = [];
  if (p.sameAccount) tags.push("this account");
  if (p.role === "read-only") tags.push("read-only");
  return tags.length ? `${p.hostname} (${tags.join(", ")})` : p.hostname;
}

export function renderSyncStatusBody(
  root: Box,
  state: SyncStatusState,
  actions: SyncStatusActions,
): void {
  const { transfers, shares, conflicts } = state;
  const devices = state.devices ?? [];
  root.replaceChildren([]);
  root
    .flexCol()
    .gap(10)
    .padY(10)
    .padX(12)
    .font("VT323, monospace")
    .size(14)
    .minW(340)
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
    const activeTransferShares = new Set(
      transfers.filter((t) => t.status === "active").map((t) => t.shareId),
    );
    for (const s of shares) {
      const isReadOnly = s.role === "read-only";
      const heading = isReadOnly
        ? `${s.name} (read-only) → ${s.localRoot}`
        : `${s.name} → ${s.localRoot}`;
      const isBusy = activeTransferShares.has(s.id);
      const stop = s.paused ? undefined : s.stopped;
      const problems = s.problems ?? [];
      const isUpToDate =
        !s.paused &&
        !stop &&
        !problems.length &&
        !isBusy &&
        (s.lastSyncAt !== null || s.peers.length > 0);
      const statusText = s.paused
        ? "Paused"
        : stop
          ? stopWords(stop, s.role).text
          : s.peers.length
            ? `${isUpToDate ? "✓ Up to date · " : ""}Peers: ${s.peers.map(formatPeerLabel).join(", ")}`
            : isUpToDate
              ? "✓ Up to date · Waiting for peers…"
              : "Waiting for peers…";
      const unproven = (s.unproven ?? []).map(({ hostname, why }) => `${hostname}: ${why}`);

      const metaParts: string[] = [];
      if (s.lastSyncAt) metaParts.push(`Last sync: ${dateTimeText(s.lastSyncAt)}`);
      if ((s.ignoreRuleCount ?? 0) > 0) {
        const count = s.ignoreRuleCount ?? 0;
        metaParts.push(`.syncignore: ${String(count)} rule${count === 1 ? "" : "s"}`);
      }
      if (s.offlineRelay) metaParts.push("Blossom relay: On");

      const block = new Box()
        .flexCol()
        .gap(4)
        .borderTop(fg(0.15))
        .padT(6)
        .child(new Text().text(heading))
        .child(new Text().opacity(0.75).text(statusText));
      if (unproven.length && !s.paused)
        block.child(new Text().opacity(0.75).text(`Not synced with ${unproven.join(", ")}`));
      if (metaParts.length) {
        block.child(new Text().opacity(0.65).text(metaParts.join(" · ")));
      }
      for (const problem of problems.slice(0, PROBLEMS_SHOWN))
        block.child(new Text().foreground(warn()).text(problemWords(problem)));
      if (problems.length > PROBLEMS_SHOWN) {
        const more = problems.length - PROBLEMS_SHOWN;
        block.child(new Text().foreground(warn()).text(`And ${String(more)} more.`));
      }
      if (stop) {
        const answers = new Box().flexRow().gap(6).mT(2);
        for (const { answer, label } of stopWords(stop, s.role).choices)
          answers.child(
            new Button(label).onClick(() => {
              void actions.answerStop?.(s, answer);
            }),
          );
        block.child(answers);
      }
      if (s.letOut && !stop && !s.paused) {
        block.child(new Text().foreground(warn()).text(letOutWords(s.letOut))).child(
          new Box().flexRow().child(
            new Button(LET_OUT_LABEL).onClick(() => {
              void actions.agreeToList?.(s);
            }),
          ),
        );
      }
      const actionRow = new Box()
        .flexRow()
        .gap(6)
        .mT(2)
        .child(
          new Button(s.paused ? "Resume" : "Pause").tint().onClick(() => {
            void actions.togglePause(s);
          }),
        );
      if (!isReadOnly) {
        actionRow.child(
          new Button("Copy invite").tint().onClick(() => {
            void actions.copyInvite(s);
          }),
        );
      }
      if (s.readOnlyInviteUrl && actions.copyReadOnlyInvite) {
        actionRow.child(
          new Button("Copy read-only").tint().onClick(() => {
            void actions.copyReadOnlyInvite?.(s);
          }),
        );
      }
      actionRow.child(
        new Button("Open folder").tint().onClick(() => {
          void actions.openFolder(s);
        }),
      );
      block.child(actionRow);
      root.child(block);
    }
  }

  if (devices.length) {
    root.child(h("Your devices"));
    for (const dev of devices) {
      const devBlock = new Box()
        .flexCol()
        .gap(4)
        .borderTop(fg(0.15))
        .padT(6)
        .child(new Text().text(`${dev.hostname}${dev.online ? " (online)" : " (offline)"}`));
      if (dev.unproven) {
        devBlock.child(new Text().opacity(0.65).text(dev.unproven));
      } else if (!dev.shares.length) {
        devBlock.child(new Text().opacity(0.65).text("No synced folders shared yet."));
      } else {
        for (const ds of dev.shares) {
          const row = new Box()
            .flexRow()
            .justify("between")
            .gap(6)
            .child(
              new Text()
                .opacity(0.85)
                .text(ds.role === "read-only" ? `${ds.name} (read-only)` : ds.name),
            );
          if (ds.joined) {
            row.child(new Text().opacity(0.65).text("Synced here"));
          } else if (actions.syncFromDevice) {
            row.child(
              new Button("Sync here").tint().onClick(() => {
                void actions.syncFromDevice?.(dev.deviceId, ds.roomId);
              }),
            );
          }
          devBlock.child(row);
        }
      }
      root.child(devBlock);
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
  async copyReadOnlyInvite(share) {
    try {
      await copyText(share.readOnlyInviteUrl || share.inviteUrl);
      setNotice("Read-only invite link copied.");
    } catch (e) {
      console.warn("[sync-status] clipboard failed", e);
      setNotice("Clipboard unavailable.");
    }
  },
  async toggleOfflineRelay(share) {
    try {
      const next = !share.offlineRelay;
      await setSyncShareOfflineRelay(share.id, next);
      setNotice(next ? "Blossom offline relay enabled." : "Blossom offline relay disabled.");
    } catch (e) {
      console.warn("[sync-status] relay toggle failed", e);
      setNotice("Could not update offline relay.");
    }
  },
  async answerStop(share, answer) {
    try {
      if (share.stopped) await answerSyncShareStop(share.id, share.stopped.question, answer);
    } catch (e) {
      console.warn("[sync-status] answer failed", e);
      setNotice("Could not go on with this folder.");
    }
  },
  async agreeToList(share) {
    try {
      await agreeToSyncList(share.id, share.letOut ?? []);
    } catch (e) {
      console.warn("[sync-status] agreeing failed", e);
      setNotice("Could not change what is synced.");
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
  async syncFromDevice(deviceId, roomId) {
    try {
      await joinSyncShareFromDevice(deviceId, roomId);
      setNotice("Synced folder from your device.");
    } catch (e) {
      console.warn("[sync-status] device pairing failed", e);
      setNotice("Could not sync folder from device.");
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
      devices: snap.devices,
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
      width: 440,
      height: 440,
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
