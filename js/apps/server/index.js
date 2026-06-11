// Server — net-web's control panel. Four views (sidebar nav):
//   Status  — on/off switch, hostname, pubkey, total/last/peers, "visit"
//   Live KV — kvSnapshot table; click value to edit, X to delete, Clear all
//   Files   — read-only cb-tree of the deployed copy (/Public)
//   Log     — live-updating list of every webReq the host answered
//
// Lifecycle: factory pattern. The sidebar value selects the view; per-view
// updaters subscribe to the relevant signals (busOn for the serving
// property, request-log subscribe for the log) and tear down on quit. Live
// KV + Files read straight from VFS/storage (no cache) — refresh is the
// "trust nothing" button.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { tooltip } from "../../tooltip.js";
import { openApp } from "../../app-registry.js";
import { confirmDialog, promptDialog } from "../../dialog.js";
import { stat as vfsStat, list as vfsList } from "../../vfs/index.js";

import {
  PUBLIC_ROOT,
  getWebIdentity,
  getServingEnabledSync,
  setServingEnabled,
  servingEnabledProp,
} from "../../net-web/config.js";
import {
  kvSnapshot,
  kvSet,
  kvDelete,
  kvClear,
  kvVersions,
  kvVersionedKeys,
  kvRestore,
  TOPIC_KV_CHANGED,
} from "../../net-web/storage.js";
import { openMenu } from "../../menu.js";
import { getLog, getStats, clearLog, subscribe as subLog } from "../../net-web/request-log.js";
import { KIND_INFO, KIND_GET, KIND_POST } from "../../net-web/protocol.js";
import { on as busOn } from "../../bus.js";

const KIND_LABEL = { [KIND_INFO]: "INFO", [KIND_GET]: "GET", [KIND_POST]: "POST" };

function fmtAgo(ms) {
  if (!ms) return "never";
  const diff = Date.now() - ms;
  if (diff < 5_000) return "just now";
  if (diff < 60_000) return Math.round(diff / 1000) + "s ago";
  if (diff < 3_600_000) return Math.round(diff / 60_000) + "m ago";
  if (diff < 86_400_000) return Math.round(diff / 3_600_000) + "h ago";
  return Math.round(diff / 86_400_000) + "d ago";
}

function fmtTime(ms) {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

function shortPeer(p) {
  if (!p) return "—";
  if (p === "self") return "self";
  return p.length > 10 ? p.slice(0, 8) + "…" : p;
}

export function create() {
  let win = null;
  let els = null;
  let currentView = "status";
  // Subscriptions to tear down on quit.
  let unsubServing = null;
  let unsubLog = null;
  let unsubKv = null;
  let lastAgoTimer = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "server",
      title: "Server",
      singleton: true,
      width: 720,
      height: 480,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/server/template.html", "tpl-server"),
      setup: wireUp,
    });
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    clearInterval(lastAgoTimer);
    lastAgoTimer = null;
    if (unsubServing) unsubServing();
    if (unsubLog) unsubLog();
    if (unsubKv) unsubKv();
    unsubServing = null;
    unsubLog = null;
    unsubKv = null;
    win = null;
    els = null;
  }

  async function wireUp(mountedWin, root) {
    win = mountedWin;
    els = {
      sidebar: root.querySelector(".server-sidebar"),
      views: Array.from(root.querySelectorAll(".server-view")),
      statusBar: root.querySelector(".server-statusbar-text"),
      // Status view
      led: root.querySelector(".server-serving-led"),
      servingText: root.querySelector(".server-serving-text"),
      servingToggle: root.querySelector(".server-serving-toggle"),
      hostname: root.querySelector(".server-hostname"),
      pubkey: root.querySelector(".server-pubkey"),
      statTotal: root.querySelector(".server-stat-total"),
      statPeers: root.querySelector(".server-stat-peers"),
      statLast: root.querySelector(".server-stat-last"),
      visit: root.querySelector(".server-visit"),
      // Live KV
      kvContent: root.querySelector(".server-store-content"),
      kvRefresh: root.querySelector(".server-store-refresh"),
      kvClear: root.querySelector(".server-store-clear"),
      // Files
      filesContent: root.querySelector(".server-files-content"),
      filesRefresh: root.querySelector(".server-files-refresh"),
      // Log
      logContent: root.querySelector(".server-log-content"),
      logRefresh: root.querySelector(".server-log-refresh"),
      logClear: root.querySelector(".server-log-clear"),
    };

    els.sidebar.addEventListener("sidebar-change", (/** @type {CustomEvent} */ e) => {
      showView(e.detail.value);
    });

    // Status — serving toggle + live updates from the bus property. The
    // property's .on() fires immediately with the current value (handles
    // initial sync) and again on every set().
    els.servingToggle.addEventListener("click", () => {
      setServingEnabled(!getServingEnabledSync());
    });
    unsubServing = servingEnabledProp.on(() => syncServing());

    els.visit.addEventListener("click", async () => {
      try {
        const id = await getWebIdentity();
        openApp("surf", { url: "surf://" + id.pubkey + "/" });
      } catch (e) {
        console.warn("[server] visit failed:", e);
      }
    });
    await populateIdentity();

    // Live KV — refresh on every storage mutation (a peer's POST that
    // ticks the hit counter, the author's own edit, etc.) so the view
    // tracks reality without polling. The render only runs when the KV
    // tab is the active view.
    els.kvRefresh.addEventListener("click", renderKv);
    els.kvClear.addEventListener("click", async () => {
      if (await confirmDialog("Clear the entire live store? Visitors lose all data.")) {
        await kvClear();
      }
    });
    unsubKv = busOn(TOPIC_KV_CHANGED, () => {
      if (currentView === "store") renderKv();
    });

    // Files
    els.filesRefresh.addEventListener("click", renderFiles);

    // Log
    els.logRefresh.addEventListener("click", renderLog);
    els.logClear.addEventListener("click", () => {
      clearLog();
      renderLog();
      renderStatusStats();
    });
    unsubLog = subLog(() => {
      renderStatusStats();
      if (currentView === "log") renderLog();
    });
    renderStatusStats();

    // "Last request: 30s ago" needs to keep ticking even with no new events.
    lastAgoTimer = setInterval(() => {
      if (currentView === "status") renderStatusStats();
    }, 5000);

    showView("status");
  }

  function showView(value) {
    currentView = value;
    for (const v of els.views) {
      v.hidden = v.getAttribute("data-view") !== value;
    }
    if (value === "store") renderKv();
    else if (value === "files") renderFiles();
    else if (value === "log") renderLog();
    else if (value === "status") renderStatusStats();
  }

  // ── Status ────────────────────────────────────────────────────────

  function syncServing() {
    const on = getServingEnabledSync();
    els.led.setAttribute("data-on", on ? "true" : "false");
    els.servingText.textContent = on
      ? "Serving — peers can reach this site"
      : "Off — peers see EDISABLED";
    els.servingToggle.textContent = on ? "Turn off" : "Turn on";
    if (els.statusBar) {
      els.statusBar.textContent = on ? "Online" : "Off";
    }
  }

  async function populateIdentity() {
    try {
      const id = await getWebIdentity();
      els.hostname.textContent = id.hostname || "—";
      els.pubkey.textContent = id.pubkey || "—";
      tooltip(els.pubkey, "Click to copy");
      els.pubkey.addEventListener("click", () => {
        navigator.clipboard?.writeText(id.pubkey).catch(() => {});
      });
    } catch (e) {
      console.warn("[server] identity:", e);
    }
  }

  function renderStatusStats() {
    if (!els) return;
    const s = getStats();
    els.statTotal.textContent = String(s.total);
    els.statPeers.textContent = String(s.peerCount);
    els.statLast.textContent = s.last ? fmtAgo(s.last.time) : "never";
  }

  // ── Live KV ───────────────────────────────────────────────────────

  // Per-key history menu (kv-versions, see net-web/storage.js): prior
  // values newest-first; picking one writes it back via kvRestore (which
  // captures the current value first, so the restore is undoable).
  async function openKvHistory(anchorBtn, k) {
    let versions = [];
    try {
      versions = await kvVersions(k);
    } catch {}
    const rect = anchorBtn.getBoundingClientRect();
    const items =
      versions.length === 0
        ? [{ label: "No history", disabled: true }]
        : versions.map((v) => ({
            label: `${new Date(v.ts).toLocaleString()} — ${String(v.value)}`,
            action: () => kvRestore(k, v.value),
          }));
    openMenu({ x: rect.left, y: rect.bottom, items });
  }

  async function renderKv() {
    els.kvContent.replaceChildren();
    let snap = {};
    try {
      snap = await kvSnapshot();
    } catch {}
    // Keys with history but no live value (deleted / cleared) render as
    // dimmed recovery rows — history is the whole point of keeping them
    // visible after a misclicked Delete.
    let versionedKeys = [];
    try {
      versionedKeys = await kvVersionedKeys();
    } catch {}
    const live = Object.keys(snap);
    const deleted = versionedKeys.filter((k) => !(k in snap));
    const keys = [...live, ...deleted].sort();
    if (keys.length === 0) {
      const empty = document.createElement("div");
      empty.className = "server-empty";
      empty.textContent = "Store is empty.";
      els.kvContent.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "server-kv-table";
    for (const k of keys) {
      const isDeleted = !(k in snap);
      const tr = document.createElement("tr");
      if (isDeleted) tr.className = "server-kv-deleted";
      const tdKey = document.createElement("td");
      tdKey.className = "server-kv-key";
      tdKey.textContent = k;
      const tdVal = document.createElement("td");
      tdVal.className = "server-kv-val";
      if (isDeleted) {
        tdVal.textContent = "(deleted)";
        tooltip(tdVal, "Restore from history");
      } else {
        tdVal.textContent = String(snap[k]);
        tooltip(tdVal, "Click to edit");
        tdVal.addEventListener("click", async () => {
          const next = await promptDialog(`Value for "${k}"`, { defaultValue: String(snap[k]) });
          if (next == null) return;
          const n = Number(next);
          const val = next !== "" && !Number.isNaN(n) && String(n) === next ? n : next;
          await kvSet(k, val);
          // TOPIC_KV_CHANGED fires from kvSet — re-render is wired via subscribe.
        });
      }
      const tdHist = document.createElement("td");
      tdHist.className = "server-kv-hist";
      const histBtn = document.createElement("button");
      histBtn.type = "button";
      const clock = document.createElement("span");
      clock.className = "px-icon px-clock";
      histBtn.appendChild(clock);
      tooltip(histBtn, "History");
      histBtn.addEventListener("click", () => openKvHistory(histBtn, k));
      tdHist.appendChild(histBtn);
      const tdDel = document.createElement("td");
      tdDel.className = "server-kv-del";
      if (!isDeleted) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        const x = document.createElement("span");
        x.className = "px-icon px-close";
        delBtn.appendChild(x);
        tooltip(delBtn, "Delete");
        delBtn.addEventListener("click", () => kvDelete(k));
        tdDel.appendChild(delBtn);
      }
      tr.append(tdKey, tdVal, tdHist, tdDel);
      table.appendChild(tr);
    }
    els.kvContent.appendChild(table);
  }

  // ── Files ─────────────────────────────────────────────────────────

  async function renderFiles() {
    els.filesContent.replaceChildren();
    const exists = await vfsStat(PUBLIC_ROOT).catch(() => null);
    if (!exists) {
      const empty = document.createElement("div");
      empty.className = "server-empty";
      empty.textContent = "Nothing published yet.";
      els.filesContent.appendChild(empty);
      return;
    }
    const tree = /** @type {any} */ (document.createElement("cb-tree"));
    tree.className = "server-files-tree";
    const nodes = await buildFileNodes(PUBLIC_ROOT);
    tree.nodes = nodes;
    tree.expanded = new Set(collectAllFolderIds(nodes));
    els.filesContent.appendChild(tree);
  }

  async function buildFileNodes(dir) {
    let entries = [];
    try {
      entries = await vfsList(dir);
    } catch {}
    const folders = entries
      .filter((e) => e.type === "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries
      .filter((e) => e.type !== "folder")
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodes = [];
    for (const f of folders) {
      nodes.push({
        id: f.path,
        label: f.name,
        icon: "px-folder",
        children: await buildFileNodes(f.path),
      });
    }
    for (const p of files) {
      nodes.push({ id: p.path, label: p.name, icon: p.icon || "px-file-text" });
    }
    return nodes;
  }

  function collectAllFolderIds(nodes) {
    const out = [];
    for (const n of nodes) {
      if (n.children) {
        out.push(n.id);
        out.push(...collectAllFolderIds(n.children));
      }
    }
    return out;
  }

  // ── Request log ───────────────────────────────────────────────────

  function renderLog() {
    els.logContent.replaceChildren();
    const log = getLog();
    if (log.length === 0) {
      const empty = document.createElement("div");
      empty.className = "server-empty";
      empty.textContent = "No requests served yet.";
      els.logContent.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "server-log-table";
    const thead = document.createElement("thead");
    const trh = document.createElement("tr");
    for (const h of ["Time", "Peer", "Kind", "Path", "Status", "ms"]) {
      const th = document.createElement("th");
      th.textContent = h;
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    // Newest first — easier to scan after a flurry of activity.
    for (let i = log.length - 1; i >= 0; i--) {
      const e = log[i];
      const tr = document.createElement("tr");
      tr.className = "server-log-row";
      tr.setAttribute("data-ok", String(!!e.ok));
      const cells = [
        cell(fmtTime(e.time)),
        cell(shortPeer(e.peer), "server-log-peer"),
        cell(KIND_LABEL[e.kind] || String(e.kind)),
        cell(e.path || "—", "server-log-path"),
        statusCell(e),
        cell(String(e.ms), "server-log-ms"),
      ];
      for (const c of cells) tr.appendChild(c);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    els.logContent.appendChild(table);
  }

  function cell(text, cls = "") {
    const td = document.createElement("td");
    if (cls) td.className = cls;
    td.textContent = text;
    return td;
  }
  function statusCell(e) {
    const td = document.createElement("td");
    const span = document.createElement("span");
    span.className = e.ok ? "server-log-status-ok" : "server-log-status-err";
    span.textContent = e.ok ? "ok" : e.error || "err";
    td.appendChild(span);
    return td;
  }

  return { show, hide, isVisible, onQuit };
}
