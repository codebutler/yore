// Singleton Sync Status window opened from the tray.

import { mountWindow } from "../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../window-actions.ts";
import { statusProp, type TransferRow, type ShareStatusView, type ConflictRow } from "./status.ts";
import { openApp } from "../app-registry.ts";

type Win = Awaited<ReturnType<typeof mountWindow>>;

let win: Win | null = null;
let winPromise: Promise<Win> | null = null;
let unsub: (() => void) | null = null;
let bodyEl: HTMLElement | null = null;

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderBody(
  root: HTMLElement,
  transfers: TransferRow[],
  shares: ShareStatusView[],
  conflicts: ConflictRow[],
) {
  root.replaceChildren();
  root.style.cssText =
    "display:flex;flex-direction:column;gap:10px;padding:10px 12px;font:14px VT323,monospace;min-width:300px;";

  const h = (text: string) => {
    const el = document.createElement("div");
    el.textContent = text;
    el.style.cssText = "opacity:0.7;font-size:16px;";
    return el;
  };

  root.appendChild(h("Transfers"));
  const active = transfers.filter(
    (t) => t.status === "active" || t.status === "done" || t.status === "error",
  );
  if (!active.length) {
    const empty = document.createElement("div");
    empty.textContent = "No transfers right now.";
    empty.style.opacity = "0.75";
    root.appendChild(empty);
  } else {
    for (const t of active.slice(0, 12)) {
      const row = document.createElement("div");
      const arrow = t.direction === "upload" ? "↑" : "↓";
      const pct =
        t.bytesTotal > 0
          ? Math.round((t.bytesDone / t.bytesTotal) * 100)
          : t.status === "done"
            ? 100
            : 0;
      row.textContent = `${arrow} ${t.path} — ${fmtBytes(t.bytesDone)}/${fmtBytes(t.bytesTotal)} (${pct}%) · ${t.peerName}`;
      row.style.cssText = "line-height:1.35;";
      root.appendChild(row);
    }
  }

  root.appendChild(h("Folders"));
  if (!shares.length) {
    const empty = document.createElement("div");
    empty.textContent = "No synced folders. Open Sync Settings to add one.";
    empty.style.opacity = "0.75";
    root.appendChild(empty);
  } else {
    for (const s of shares) {
      const block = document.createElement("div");
      block.style.cssText = "border-top:1px solid rgb(var(--c-fg)/0.15);padding-top:6px;";
      const title = document.createElement("div");
      title.textContent = `${s.name} → ${s.localRoot}`;
      block.appendChild(title);
      const peers = document.createElement("div");
      peers.style.opacity = "0.75";
      peers.textContent = s.peers.length
        ? `Peers: ${s.peers.map((p) => p.hostname).join(", ")}`
        : "Waiting for peers…";
      block.appendChild(peers);
      if (s.lastSyncAt) {
        const last = document.createElement("div");
        last.style.opacity = "0.65";
        last.textContent = `Last sync: ${new Date(s.lastSyncAt).toLocaleString()}`;
        block.appendChild(last);
      }
      root.appendChild(block);
    }
  }

  if (conflicts.length) {
    root.appendChild(h("Conflicts"));
    for (const c of conflicts.slice(0, 8)) {
      const row = document.createElement("div");
      row.textContent = `${c.path} (from ${c.peerHostname})`;
      root.appendChild(row);
    }
  }

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:8px;margin-top:4px;";
  const settingsBtn = document.createElement("button");
  settingsBtn.textContent = "Sync Settings…";
  settingsBtn.addEventListener("click", () => {
    void openApp("settings-sync");
  });
  actions.appendChild(settingsBtn);
  root.appendChild(actions);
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
    bodyEl = document.createElement("div");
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
    w.setAttribute("icon", "px-sync");
    paint();
    if (!unsub) unsub = statusProp.on(() => paint());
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
