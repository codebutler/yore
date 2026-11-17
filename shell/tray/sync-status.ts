// Singleton Sync Status window opened from the tray.

import { mountWindow } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import {
  statusProp,
  type TransferRow,
  type ShareStatusView,
  type ConflictRow,
} from "../../sdk/system/sync/internal/status.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { Box, Button, foregroundColor as fg, Text } from "../../sdk/gui/toolkit.ts";

type Win = Awaited<ReturnType<typeof mountWindow>>;

let win: Win | null = null;
let winPromise: Promise<Win> | null = null;
let unsub: (() => void) | null = null;
let bodyEl: Box | null = null;

function fmtBytes(n: number): string {
  if (n < 1024) return `${String(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderBody(
  root: Box,
  transfers: TransferRow[],
  shares: ShareStatusView[],
  conflicts: ConflictRow[],
) {
  root.replaceChildren([]);
  root.flexCol().gap(10).padY(10).padX(12).font("VT323, monospace").size(14).minW(300);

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
      const block = new Box()
        .borderTop(fg(0.15))
        .padT(6)
        .child(new Text().text(`${s.name} → ${s.localRoot}`))
        .child(
          new Text()
            .opacity(0.75)
            .text(
              s.peers.length
                ? `Peers: ${s.peers.map((p) => p.hostname).join(", ")}`
                : "Waiting for peers…",
            ),
        );
      if (s.lastSyncAt) {
        block.child(
          new Text().opacity(0.65).text(`Last sync: ${new Date(s.lastSyncAt).toLocaleString()}`),
        );
      }
      root.child(block);
    }
  }

  if (conflicts.length) {
    root.child(h("Conflicts"));
    for (const c of conflicts.slice(0, 8)) {
      root.child(new Text().text(`${c.path} (from ${c.peerHostname})`));
    }
  }

  root.child(
    new Box()
      .flexRow()
      .gap(8)
      .mT(4)
      .child(
        new Button("Sync Settings…").onClick(() => {
          void openApp("settings-sync");
        }),
      ),
  );
}

function paint() {
  if (!bodyEl) return;
  const snap = statusProp.get();
  renderBody(bodyEl, snap.transfers, snap.shares, snap.conflicts);
}

async function ensureWin(): Promise<Win> {
  if (win) return win;
  if (winPromise) return winPromise;
  winPromise = (async () => {
    bodyEl = new Box();
    const w = await mountWindow({
      app: "folder-sync",
      title: "Sync Status",
      width: 380,
      height: 360,
      singleton: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noTaskButton: true,
      noResize: true,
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
