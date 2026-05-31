// Internals — the consolidated successor to Task Manager + Bus Monitor +
// Registry Editor. Seven tabs in a single window:
//
//   Processes   — every running app + service, with Quit (cooperative)
//                 and Kill (forceful) buttons. List is derived from the
//                 registry's process records (TOPIC_PROCESSES_CHANGED) +
//                 active services (TOPIC_SERVICES_CHANGED), not from a
//                 polling tick.
//   Performance — frame-time + memory live samples.
//   File System — VFS mounts list + storage estimate.
//   Bus         — D-Bus's dbus-monitor for our in-process bus. Live event
//                 log + property browser.
//   Network     — connection status + per-message log.
//   Catalog     — app registry / file types / URL schemes browser.
//   Registry    — localStorage browser/editor.
//
// Built on pc-ui (Solid + universal widget library). The shell — window
// mount + the top-level Tabs strip + the tab-host div — is declarative
// via the pc-ui widget catalog (defineApp + Tabs + Container); the
// seven tab CONTROLLERS stay imperative
// (`mount(host)` → `{ unmount }`) because each is a complex data-driven
// view (Table for processes, log streams for bus/network, tree-keyed
// editor for registry) where reactive overhead wouldn't pay for itself.
// A createEffect watches state.activeTab and remounts the right
// controller into the host div, ensuring previous subs/intervals tear
// down on switch.
//
// All resources (intervals, listeners, bus subs, observers) are acquired
// through the proc.* helpers so killApp('internals') tears them down even
// when the cooperative quit() never runs. Tab controllers (mount/unmount)
// gate work to the active tab so background tabs don't churn.

import { createMutable, createEffect, onCleanup } from "solid-js";
import { defineApp, Box, VStack, Tabs } from "pc-ui";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { createTableElement } from "../../lib/pc-ui-dom/widgets/table.js";
import { on as busOn } from "../../bus.js";
import { TOPIC_BEFORE_CLOSE } from "../../window-actions.js";

// Inline styles for the JSX-level widget composition (just the outer
// body + tab host — every tab controller is imperative-DOM-only and
// targets the per-shadow stylesheet below by `mon-*` class name).
const bodyStyle = {
  display: "flex",
  flexDirection: "column",
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  fontFamily: '"VT323", monospace',
  color: "rgb(var(--c-fg) / 0.9)",
  minHeight: 0,
};
const tabBodyStyle = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};

// Per-shadow stylesheet for the imperatively-built tab content (DOM
// elements created via `el()` helper carry `.mon-*` classes — 30+ of
// them across 7 tab controllers — and rely on this sheet for layout
// and theming). cb-tree is self-contained and supplies its own CSS;
// the Table widget owns its styling via per-window emotion css() and
// the `cb-table-legacy` rules adopted system-wide via app-styles.
const INTERNALS_CSS = `
/* ── Shared button ──────────────────────────────────────────────── */
.mon-btn {
  font-family: 'VT323', monospace;
  font-size: 14px;
  padding: 2px 10px;
  border: 1px solid rgb(var(--c-accent) / 0.5);
  background: rgb(var(--c-accent) / 0.08);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
}
.mon-btn:hover  { background: rgb(var(--c-accent) / 0.22); }
.mon-btn:active { background: rgb(var(--c-accent) / 0.34); }
.mon-btn.is-active { background: rgb(var(--c-accent) / 0.28); border-color: rgb(var(--c-accent) / 0.85); }
.mon-btn[disabled] { opacity: 0.4; cursor: var(--cursor-not-allowed); }
.mon-btn-kill {
  border-color: rgb(220 80 80 / 0.7);
  background: rgb(220 80 80 / 0.12);
  color: rgb(220 80 80 / 0.95);
  margin-left: 4px;
}
.mon-iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid rgb(var(--c-accent) / 0.5);
  background: rgb(var(--c-accent) / 0.08);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
  flex: 0 0 auto;
  font-size: 14px;
}
.mon-iconbtn:hover  { background: rgb(var(--c-accent) / 0.22); }
.mon-iconbtn:active { background: rgb(var(--c-accent) / 0.34); }
.mon-iconbtn.is-active { background: rgb(var(--c-accent) / 0.28); border-color: rgb(var(--c-accent) / 0.85); }
.mon-iconbtn[disabled] { opacity: 0.4; cursor: var(--cursor-not-allowed); }
.mon-btn-kill:hover  { background: rgb(220 80 80 / 0.25); }
.mon-btn-kill:active { background: rgb(220 80 80 / 0.4); }

/* ── Processes tab ──────────────────────────────────────────────── */
.mon-proc-body { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.mon-proc-body > .cb-table-legacy,
.mon-apps-body > .cb-table-legacy,
.mon-bus-subbody > .cb-table-legacy { flex: 1 1 auto; min-height: 0; }
.mon-scroll { flex: 1 1 auto; overflow: auto; position: relative; min-height: 0; }
.mon-table { width: 100%; border-collapse: collapse; font-size: 16px; }
.mon-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  font-weight: 600;
  padding: 6px 10px;
  background: rgb(var(--c-accent) / 0.12);
  color: rgb(var(--c-fg) / 0.95);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
}
.mon-col-num    { width: 70px;  text-align: right !important; }
.mon-col-action { width: 140px; text-align: right !important; }
.mon-table tbody tr               { border-bottom: 1px solid rgb(var(--c-accent) / 0.12); }
.mon-table tbody tr:nth-child(odd){ background: rgb(var(--c-accent) / 0.04); }
.mon-table tbody tr:hover         { background: rgb(var(--c-accent) / 0.1); }
.mon-table tbody td { padding: 4px 10px; vertical-align: middle; }
.mon-cell-num { text-align: right; font-variant-numeric: tabular-nums; color: rgb(var(--c-fg) / 0.75); }
.mon-cell-action { text-align: right; }
.mon-icon { font-size: 18px; margin-right: 8px; vertical-align: -0.2em; color: rgb(var(--c-fg) / 0.85); }
.mon-kind-tag {
  margin-left: 6px;
  padding: 0 6px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.55);
  border: 1px solid rgb(var(--c-accent) / 0.3);
  border-radius: 2px;
  vertical-align: middle;
}
cb-empty.mon-empty { display: none; }
.mon-proc-body[data-empty="1"] .cb-table-legacy { display: none; }
.mon-proc-body[data-empty="1"] cb-empty.mon-empty { display: block; }

/* ── Performance tab ────────────────────────────────────────────── */
.mon-perf-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; width: 100%; }
.mon-perf-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mon-perf-row { display: grid; grid-template-columns: 72px 1fr; gap: 8px; align-items: stretch; }
.mon-perf-vmeter {
  width: 72px; height: 96px; display: block;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.2);
}
.mon-perf-spark {
  width: 100%; height: 96px; display: block;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.2);
}
.mon-perf-stats { font-size: 14px; font-variant-numeric: tabular-nums; color: rgb(var(--c-fg) / 0.9); }

/* ── Bus tab ────────────────────────────────────────────────────── */
.mon-bus-body { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.mon-bus-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: rgb(var(--c-accent) / 0.08);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.mon-bus-filter { flex: 1 1 auto; min-width: 80px; }
.mon-bus-subbody { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.mon-events-sub, .mon-props-sub { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.mon-bus-footer { font-variant-numeric: tabular-nums; }
.mon-bus-log { overflow: auto; font-size: 14px; line-height: 1.3; min-height: 0; }
.mon-bus-row {
  display: grid;
  grid-template-columns: 64px 40px auto 1fr;
  gap: 6px;
  padding: 2px 8px;
  cursor: var(--cursor-pointer);
  border-bottom: 1px dotted rgb(var(--c-accent) / 0.12);
  align-items: baseline;
  white-space: nowrap;
}
.mon-bus-row:hover { background: rgb(var(--c-accent) / 0.08); }
.mon-bus-row.is-selected { background: rgb(var(--c-accent) / 0.18); }
.mon-bus-row-property .mon-bus-kind { color: rgb(var(--c-accent) / 0.85); }
.mon-bus-row-signal   .mon-bus-kind { color: rgb(var(--c-fg) / 0.55); }
.mon-bus-ts { color: rgb(var(--c-fg) / 0.45); font-variant-numeric: tabular-nums; text-align: right; }
.mon-bus-kind { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.8; }
.mon-bus-topic   { color: rgb(var(--c-fg) / 0.95); font-weight: 600; }
.mon-bus-preview { color: rgb(var(--c-fg) / 0.7); overflow: hidden; text-overflow: ellipsis; }
.mon-bus-detail-panel {
  overflow: auto;
  margin: 0;
  padding: 8px 10px;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.25);
  color: rgb(var(--c-fg) / 0.85);
  font-size: 12px;
  line-height: 1.35;
  white-space: pre-wrap;
  word-break: break-all;
  min-width: 0;
  min-height: 0;
}
.mon-bus-detail-panel.is-empty { color: rgb(var(--c-fg) / 0.45); font-style: italic; }
.mon-bus-props { overflow: auto; font-size: 14px; min-height: 0; }
.mon-bus-prop-row {
  padding: 4px 8px;
  border-bottom: 1px dotted rgb(var(--c-accent) / 0.12);
  cursor: var(--cursor-pointer);
}
.mon-bus-prop-row:hover { background: rgb(var(--c-accent) / 0.08); }
.mon-bus-prop-row.is-selected { background: rgb(var(--c-accent) / 0.18); }
.mon-bus-prop-topic { color: rgb(var(--c-fg) / 0.95); font-weight: 600; line-height: 1.2; }
.mon-bus-prop-value { color: rgb(var(--c-fg) / 0.7); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── Network tab ────────────────────────────────────────────────── */
.mon-net-body { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.mon-net-status-sub {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mon-net-conns {
  display: flex;
  flex-direction: column;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.02);
}
.mon-net-conn { padding: 6px 8px; border-bottom: 1px dotted rgb(var(--c-accent) / 0.2); }
.mon-net-conn:last-child { border-bottom: none; }
.mon-net-conn-head {
  display: flex; align-items: baseline; justify-content: space-between;
  gap: 8px; font-size: 14px;
}
.mon-net-conn-room { font-weight: 600; color: rgb(var(--c-fg) / 0.95); word-break: break-all; }
.mon-net-conn-meta { font-size: 12px; color: rgb(var(--c-fg) / 0.6); white-space: nowrap; }
.mon-net-peers { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px; }
.mon-net-peer {
  font-family: 'VT323', monospace;
  font-size: 12px;
  padding: 1px 6px;
  border: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.06);
  color: rgb(var(--c-fg) / 0.85);
  word-break: break-all;
}
.mon-net-log {
  overflow: auto;
  font-size: 13px;
  line-height: 1.3;
  display: grid;
  grid-template-columns: 64px 16px auto auto 64px 1fr;
  grid-auto-rows: min-content;
  align-content: start;
  column-gap: 6px;
  min-height: 0;
}
.mon-net-row {
  display: grid;
  grid-template-columns: subgrid;
  grid-column: 1 / -1;
  padding: 2px 8px;
  cursor: var(--cursor-pointer);
  border-bottom: 1px dotted rgb(var(--c-accent) / 0.12);
  align-items: baseline;
  white-space: nowrap;
}
.mon-net-row:hover { background: rgb(var(--c-accent) / 0.08); }
.mon-net-row.is-selected { background: rgb(var(--c-accent) / 0.18); }
.mon-net-ts { color: rgb(var(--c-fg) / 0.45); font-variant-numeric: tabular-nums; text-align: right; }
.mon-net-dir { text-align: center; font-weight: 600; }
.mon-net-row-tx .mon-net-dir { color: rgb(var(--c-accent) / 0.95); }
.mon-net-row-rx .mon-net-dir { color: rgb(var(--c-fg) / 0.6); }
.mon-net-action { color: rgb(var(--c-fg) / 0.95); font-weight: 600; }
.mon-net-who    { color: rgb(var(--c-fg) / 0.7); font-size: 12px; }
.mon-net-size   { color: rgb(var(--c-fg) / 0.55); font-variant-numeric: tabular-nums; text-align: right; font-size: 12px; }
.mon-net-room   { color: rgb(var(--c-fg) / 0.55); font-size: 12px; overflow: hidden; text-overflow: ellipsis; }
.mon-net-detail-panel {
  overflow: auto;
  margin: 0;
  padding: 8px 10px;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.25);
  color: rgb(var(--c-fg) / 0.85);
  font-size: 12px;
  line-height: 1.35;
  white-space: pre-wrap;
  word-break: break-all;
  min-height: 0;
}
.mon-net-detail-panel.is-empty { color: rgb(var(--c-fg) / 0.45); font-style: italic; }
.mon-net-stats-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 6px;
}
.mon-net-stats-title { margin-top: 4px; font-size: 13px; font-weight: 600; color: rgb(var(--c-fg) / 0.85); }
.mon-net-stats-table {
  display: flex; flex-direction: column;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.02);
}
.mon-net-stats-row {
  display: grid;
  grid-template-columns: 1fr 60px 60px 80px 80px;
  gap: 6px;
  padding: 2px 6px;
  font-size: 13px;
  border-bottom: 1px dotted rgb(var(--c-accent) / 0.12);
}
.mon-net-stats-head {
  background: rgb(var(--c-accent) / 0.1);
  color: rgb(var(--c-fg) / 0.95);
  font-weight: 600;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.mon-net-stats-action { word-break: break-all; }
.mon-net-stats-n { text-align: right; font-variant-numeric: tabular-nums; color: rgb(var(--c-fg) / 0.75); }

/* ── Registry tab ───────────────────────────────────────────────── */
.mon-reg-body { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.mon-reg-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: rgb(var(--c-accent) / 0.08);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.mon-reg-count { margin-left: auto; font-size: 12px; opacity: 0.6; padding-right: 4px; }
.mon-reg-panes { flex: 1 1 auto; display: flex; min-height: 0; min-width: 0; }
cb-tree.mon-reg-tree {
  flex: 0 0 220px;
  border-right: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.03);
  padding: 4px 0;
}
.mon-reg-detail {
  flex: 1 1 auto;
  overflow: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.mon-reg-keypath {
  font-family: 'VT323', monospace;
  font-size: 13px;
  padding: 4px 6px;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.05);
  word-break: break-all;
  flex: 0 0 auto;
}
.mon-reg-meta { font-size: 12px; opacity: 0.6; flex: 0 0 auto; }
.mon-reg-value {
  font-family: 'VT323', monospace;
  font-size: 13px;
  margin: 0;
  padding: 6px 8px;
  border: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.03);
  overflow: auto;
  white-space: pre;
  flex: 1 1 auto;
  min-height: 60px;
  color: rgb(var(--c-fg) / 0.9);
}
.mon-reg-edit {
  font-family: 'VT323', monospace;
  font-size: 13px;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.03);
  color: rgb(var(--c-fg) / 0.95);
  resize: vertical;
  min-height: 120px;
  flex: 1 1 auto;
}
.mon-reg-branch-list {
  font-family: 'VT323', monospace;
  font-size: 13px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.mon-reg-branch-list li {
  padding: 2px 4px;
  cursor: var(--cursor-pointer);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mon-reg-branch-list li:hover { background: rgb(var(--c-accent) / 0.1); }

/* ── Apps tab ───────────────────────────────────────────────────── */
.mon-apps-body { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.mon-apps-table { font-size: 15px; }
.mon-apps-col-id    { width: 160px; }
.mon-apps-col-kind  { width: 90px;  color: rgb(var(--c-fg) / 0.7); }
.mon-apps-col-cat   { width: 110px; color: rgb(var(--c-fg) / 0.7); }
.mon-apps-col-type,
.mon-apps-col-scheme { width: 140px; }
.mon-apps-col-handler { width: 180px; }
.mon-apps-ref { display: inline-flex; align-items: center; gap: 4px; }
.mon-apps-ref .mon-icon { margin-right: 0; }
.mon-apps-launch {
  font-family: 'VT323', monospace;
  font-size: 15px;
  padding: 0;
  background: none;
  border: none;
  color: rgb(var(--c-accent) / 0.95);
  cursor: var(--cursor-pointer);
  text-decoration: underline;
  text-decoration-color: rgb(var(--c-accent) / 0.4);
}
.mon-apps-launch:hover { text-decoration-color: rgb(var(--c-accent) / 0.95); }
.mon-apps-cell-multi { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.mon-apps-cell-kind,
.mon-apps-cell-cat,
.mon-apps-cell-opens,
.mon-apps-cell-schemes,
.mon-apps-cell-others { color: rgb(var(--c-fg) / 0.75); }
.mon-apps-cell-type,
.mon-apps-cell-scheme { font-weight: 600; }

/* ── VFS tab ────────────────────────────────────────────────────── */
.mon-vfs-storage {
  flex: 0 0 auto;
  gap: 4px;
  border: 0;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  padding: 8px 12px;
}
.mon-vfs-bar {
  height: 14px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.06);
  overflow: hidden;
}
.mon-vfs-bar-fill {
  height: 100%; width: 0%;
  background: rgb(var(--c-accent) / 0.55);
  transition: width 0.4s ease-out;
}
.mon-vfs-col-backend  { width: 120px; color: rgb(var(--c-fg) / 0.7); }
.mon-vfs-col-writable { width: 100px; color: rgb(var(--c-fg) / 0.7); }
.mon-vfs-cell-path    { font-weight: 600; }
.mon-vfs-cell-backend,
.mon-vfs-cell-writable { color: rgb(var(--c-fg) / 0.75); }
`;
let _internalsSheet = null;
function internalsSheet() {
  if (_internalsSheet) return _internalsSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(INTERNALS_CSS);
  } catch {
    sheet.replace(INTERNALS_CSS).catch(() => {});
  }
  _internalsSheet = sheet;
  return _internalsSheet;
}

import { tooltip } from "../../tooltip.js";
import { applyIconMaskStyle, createIconSpan } from "../../lib/pc-ui-recipes/icon.js";
import { alertDialog, confirmDialog, promptDialog } from "../../dialog.js";
import {
  APPS,
  listRunningProcesses,
  listActiveServices,
  quitApp,
  killApp,
  openApp,
  getProc,
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../../app-registry.js";
import { listSchemes, appForScheme } from "../../url-schemes.js";
import { listMounts as listVfsMounts } from "../../vfs/index.js";
import { onAny, snapshotProperties, debug as busDebug } from "../../bus.js";
import {
  peerStatsProp,
  getConnections,
  getMessageLog,
  clearMessageLog,
  TOPIC_NETWORK_MESSAGE,
} from "../../network/index.js";

const APP_ID = "internals";
// proc handle is keyed by app id at the registry — safe to live at
// module level. quit/kill teardown still releases its resources.
const proc = getProc(APP_ID);

const LOG_CAP = 500;
const NET_LOG_CAP = 500;
const REG_LARGE_THRESHOLD = 50 * 1024;

const TABS = [
  { value: "processes", label: "Processes" },
  { value: "performance", label: "Performance" },
  { value: "vfs", label: "File System" },
  { value: "bus", label: "Bus" },
  { value: "network", label: "Network" },
  { value: "catalog", label: "Catalog" },
  { value: "registry", label: "Registry" },
];

// ── Pure helpers (no DOM / no state) ────────────────────────────────────

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function iconBtn(iconClass, tip, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mon-iconbtn";
  // Per-element tooltip — the global data-tooltip scraper can't see into
  // the window's shadow root, so wire each element directly.
  tooltip(btn, tip);
  const ic = document.createElement("span");
  applyIconMaskStyle(ic, iconClass);
  btn.appendChild(ic);
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function setBtnIcon(btn, iconClass, tip) {
  const ic = btn.querySelector(".px-icon");
  if (ic) applyIconMaskStyle(/** @type {HTMLElement} */ (ic), iconClass);
  if (tip != null) tooltip(btn, tip);
}

function makeActionBtn(label, cls, onClick) {
  const b = el("button", "mon-btn " + cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// Cell builders for the Processes table. The table receives a flat
// list of row objects (apps + services with a discriminator) and these
// build the label / actions DOM per row.
function buildProcLabelCell(row) {
  const wrap = document.createElement("span");
  if (row._kind === "service") {
    wrap.appendChild(document.createTextNode(row.label));
    wrap.appendChild(el("span", "mon-kind-tag", "service"));
    return wrap;
  }
  if (row.icon) wrap.appendChild(createIconSpan(row.icon, "mon-icon"));
  wrap.appendChild(document.createTextNode(row.label));
  if (row.isVisual) wrap.appendChild(el("span", "mon-kind-tag", row.kind));
  return wrap;
}
function buildProcActionsCell(row) {
  const wrap = document.createElement("span");
  if (row._kind === "service") {
    if (typeof row._serviceQuit === "function") {
      wrap.appendChild(
        makeActionBtn("Stop", "mon-btn-quit", () => {
          try {
            row._serviceQuit();
          } catch (e) {
            console.error("[internals] service quit threw:", row.id, e);
          }
        }),
      );
    }
    return wrap;
  }
  wrap.appendChild(makeActionBtn("Quit", "mon-btn-quit", () => quitApp(row.id)));
  wrap.appendChild(makeActionBtn("Kill", "mon-btn-kill", () => killApp(row.id)));
  return wrap;
}

function buildLogRow(evt, onSelect) {
  const row = el("div", "mon-bus-row mon-bus-row-" + evt.kind);
  row.dataset.evtId = String(evt.id);
  row.appendChild(el("span", "mon-bus-ts", formatTs(evt.ts)));
  row.appendChild(el("span", "mon-bus-kind", evt.kind === "property" ? "prop" : "sig "));
  row.appendChild(el("span", "mon-bus-topic", evt.topic));
  row.appendChild(el("span", "mon-bus-preview", previewPayload(evt.payload)));
  row.addEventListener("click", () => onSelect?.(evt));
  return row;
}

function buildPropRow(topic, value, onSelect) {
  const row = el("div", "mon-bus-prop-row");
  row.dataset.topic = topic;
  row.appendChild(el("div", "mon-bus-prop-topic", topic));
  row.appendChild(el("div", "mon-bus-prop-value", previewPayload(value)));
  row.addEventListener("click", () => onSelect?.(topic));
  return row;
}

function formatTs(ms) {
  return (Math.floor(ms) / 1000).toFixed(2).padStart(8, " ");
}

function previewPayload(payload) {
  if (payload === undefined) return "";
  if (payload === null) return "null";
  if (typeof payload === "string") return JSON.stringify(payload);
  if (typeof payload === "number" || typeof payload === "boolean") return String(payload);
  if (payload instanceof HTMLElement) {
    const tag = payload.tagName.toLowerCase();
    const id = payload.getAttribute("app") || payload.getAttribute("name") || "";
    return `<${tag}${id ? " " + id : ""}>`;
  }
  try {
    const s = JSON.stringify(payload);
    return s && s.length > 120 ? s.slice(0, 117) + "…" : s;
  } catch {
    return "[unserializable]";
  }
}

function formatPayload(payload) {
  if (payload === undefined) return "(no payload)";
  if (payload instanceof HTMLElement) return payload.outerHTML.slice(0, 400);
  try {
    return JSON.stringify(payload, null, 2);
  } catch {
    return String(payload);
  }
}

function buildNetLogRow(evt, onSelect) {
  const row = el("div", "mon-net-row mon-net-row-" + evt.direction);
  if (evt.id != null) row.dataset.envId = String(evt.id);
  row.appendChild(el("span", "mon-net-ts", formatTs(evt.ts)));
  row.appendChild(el("span", "mon-net-dir", evt.direction === "tx" ? "→" : "←"));
  row.appendChild(el("span", "mon-net-action", evt.action));
  const who =
    evt.direction === "tx"
      ? evt.target
        ? "to " + shortPeer(evt.target)
        : "(broadcast)"
      : "from " + shortPeer(evt.peerId);
  row.appendChild(el("span", "mon-net-who", who));
  row.appendChild(el("span", "mon-net-size", formatBytes(evt.size)));
  row.appendChild(el("span", "mon-net-room", evt.roomId || ""));
  row.addEventListener("click", () => onSelect?.(evt));
  return row;
}

function shortPeer(p) {
  if (p == null) return "?";
  if (Array.isArray(p)) return p.map(shortPeer).join(", ");
  const s = String(p);
  return s.length > 10 ? s.slice(0, 6) + "…" + s.slice(-2) : s;
}

function formatBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

function formatAgo(ts) {
  const dt = Date.now() - ts;
  if (dt < 60_000) return Math.floor(dt / 1000) + "s ago";
  if (dt < 3_600_000) return Math.floor(dt / 60_000) + "m ago";
  return Math.floor(dt / 3_600_000) + "h ago";
}

function explicitSchemes(app) {
  const out = [];
  if (app.scheme) out.push(...[].concat(app.scheme));
  if (app.schemes) out.push(...[].concat(app.schemes));
  return out.join(", ");
}

function collectFileTypeHandlers() {
  const out = new Map();
  for (const [id, app] of Object.entries(APPS)) {
    if (!Array.isArray(app.opens)) continue;
    for (const t of app.opens) {
      if (!out.has(t)) out.set(t, []);
      out.get(t).push(id);
    }
  }
  return out;
}

function schemeIsExplicit(app, scheme) {
  if (!app) return false;
  const decls = [].concat(app.scheme || [], app.schemes || []);
  return decls.includes(scheme);
}

// ── Solid component (declarative shell) ─────────────────────────────────

function Internals() {
  const state = createMutable({ activeTab: "processes" });

  /** @type {HTMLElement | null} */
  let tabHost = null;
  /** @type {{ unmount(): void } | null} */
  let controller = null;

  function mountController(host, tab) {
    if (tab === "processes") return mountProcessesTab(host);
    if (tab === "performance") return mountPerformanceTab(host);
    if (tab === "bus") return mountBusTab(host);
    if (tab === "network") return mountNetworkTab(host);
    if (tab === "catalog") return mountCatalogTab(host);
    if (tab === "vfs") return mountVfsTab(host);
    if (tab === "registry") return mountRegistryTab(host);
    return null;
  }

  // Effect: whenever activeTab changes (or tabHost first appears), tear
  // down the previous controller and mount the right one into the host.
  // This is the seam where the declarative shell dispatches into the
  // imperative tab controllers. Mirrors the calendar pattern (single
  // createEffect switching view modules by name).
  createEffect(() => {
    const tab = state.activeTab;
    if (!tabHost) return;
    if (controller) {
      try {
        controller.unmount();
      } catch (e) {
        console.warn("[internals] tab unmount threw:", e);
      }
      controller = null;
    }
    controller = mountController(tabHost, tab);
  });

  // Eager unmount on window close — we have to run BEFORE the registry's
  // maybeQuit fires its isAlive() check, otherwise the active tab's
  // intervals/listeners/observers still register as "alive" and the auto-
  // quit path short-circuits, leaving the app process running with no
  // window. Solid's onCleanup only runs from defineApp's onQuit, which
  // is downstream of the isAlive gate, so it's too late for this purpose.
  const winRef = activeWin.current;
  const unsubBeforeClose = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin !== winRef) return;
    if (controller) {
      try {
        controller.unmount();
      } catch {}
      controller = null;
    }
  });

  onCleanup(() => {
    unsubBeforeClose?.();
    if (controller) {
      try {
        controller.unmount();
      } catch {}
      controller = null;
    }
  });

  return VStack(
    { style: bodyStyle },
    Tabs({
      value: () => state.activeTab,
      onChange: (v) => {
        state.activeTab = v;
      },
      items: TABS,
    }),
    Box({
      style: tabBodyStyle,
      ref: (e) => {
        tabHost = e;
      },
    }),
  );
}

export const { create } = defineApp({
  id: APP_ID,
  title: "Internals",
  size: [720, 480],
  minWidth: 560,
  minHeight: 360,
  noResize: false,
  noMaximize: false,
  // Per-shadow stylesheet for the `mon-*` classes set imperatively by
  // each tab controller's DOM-built rows. .filter(Boolean) drops the
  // null we'd get in a headless test env without CSSStyleSheet support.
  styles: [internalsSheet()].filter(Boolean),
  component: Internals,
});

// ── Tab controllers (imperative — each mounts into a host div and
//   returns { unmount() }; the shell-level createEffect calls unmount on
//   tab switch). ────────────────────────────────────────────────────────

function mountProcessesTab(host) {
  const body = el("div", "mon-proc-body cb-selectable");

  const table = createTableElement();
  table.persist = "internals.processes";
  table.columns = [
    {
      id: "label",
      header: "App",
      accessor: (r) => r.label,
      cell: buildProcLabelCell,
      sortable: true,
      width: 280,
      minWidth: 120,
    },
    {
      id: "windows",
      header: "Windows",
      accessor: (r) => (r.isVisual || r._kind === "service" ? -1 : r.windowCount),
      cell: (r) => (r.isVisual || r._kind === "service" ? "—" : String(r.windowCount)),
      align: "right",
      sortable: true,
      width: 100,
    },
    {
      id: "tray",
      header: "Tray",
      accessor: (r) => (r.isVisual || r._kind === "service" ? -1 : r.hasTray ? 1 : 0),
      cell: (r) => (r.isVisual || r._kind === "service" ? "—" : r.hasTray ? "yes" : "—"),
      align: "right",
      sortable: true,
      width: 80,
    },
    {
      id: "actions",
      header: "Actions",
      cell: buildProcActionsCell,
      sortable: false,
      resizable: false,
      align: "right",
      width: 140,
    },
  ];
  body.appendChild(table);

  const emptyEl = el("cb-empty", "mon-empty", "Nothing running.");
  body.appendChild(emptyEl);

  const footer = el("cb-statusbar", "mon-footer");
  body.appendChild(footer);

  host.appendChild(body);

  function render() {
    const apps = listRunningProcesses();
    const services = listActiveServices();
    const rows = [
      ...apps.map((a) => ({ ...a, _kind: "process" })),
      ...services.map((s) => ({
        id: "service:" + s.id,
        label: s.label,
        icon: null,
        kind: "service",
        isVisual: false,
        windowCount: 0,
        hasTray: false,
        _kind: "service",
        _serviceQuit: s.quit,
      })),
    ];
    table.data = rows;
    const total = apps.length + services.length;
    body.dataset.empty = total === 0 ? "1" : "0";
    const appStr = `${apps.length} process${apps.length === 1 ? "" : "es"}`;
    const svcStr = services.length
      ? `, ${services.length} service${services.length === 1 ? "" : "s"}`
      : "";
    footer.textContent = `${appStr}${svcStr} running.`;
  }

  const unsubProc = proc.onBus(TOPIC_PROCESSES_CHANGED, render);
  const unsubSvc = proc.onBus(TOPIC_SERVICES_CHANGED, render);
  const tick = proc.setInterval(render, 1000);
  render();

  return {
    unmount() {
      try {
        unsubProc();
      } catch {}
      try {
        unsubSvc();
      } catch {}
      proc.clearInterval(tick);
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

// ── Performance tab ───────────────────────────────────────────────────
//
// Two panels, each laid out Win-Task-Manager style: a narrow vertical
// meter showing the live value, a wider history sparkline scrolling
// across the last 60s, and a numeric strip below.
//   CPU    — frame-time (proxy; browser has no real CPU number).
//            rAF intervals + Long Tasks API.
//   Memory — JS heap fill (Chromium performance.memory; others fall
//            back to navigator.deviceMemory static label).
//
// Storage (navigator.storage.estimate) lives on the File System tab;
// network connection info (navigator.connection) lives on the Network
// → Status sub-tab.

function mountPerformanceTab(host) {
  const body = el("div", "mon-perf-body");
  const scroll = el("div", "mon-perf-scroll cb-selectable");
  body.appendChild(scroll);

  function makePanel(title) {
    const panel = el("div", "cb-panel mon-perf-panel");
    panel.appendChild(el("div", "cb-panel-title", title));
    const row = el("div", "mon-perf-row");
    const vmeter = document.createElement("canvas");
    vmeter.className = "mon-perf-vmeter";
    const spark = document.createElement("canvas");
    spark.className = "mon-perf-spark";
    row.appendChild(vmeter);
    row.appendChild(spark);
    panel.appendChild(row);
    const stats = el("div", "mon-perf-stats", "—");
    panel.appendChild(stats);
    scroll.appendChild(panel);
    return { vmeter, spark, stats };
  }

  const cpu = makePanel("CPU (frame time)");
  const mem = makePanel("Memory");

  const footer = el("cb-statusbar", "mon-bus-footer");
  body.appendChild(footer);

  host.appendChild(body);

  // ── Sampling state ────────────────────────────────────────────────
  // Each history slot is the worst-case sample observed during a 500ms
  // window — gives 60s of history and a steady 2 Hz scroll cadence.
  // Max-per-bucket (rather than average) keeps brief spikes visible.
  const BUCKET_MS = 500;
  const FRAME_BUF = 120;
  const frames = new Float32Array(FRAME_BUF); // ms per frame (bucket max)
  const memHist = new Float32Array(FRAME_BUF); // heap fraction 0..1
  let frameIdx = 0;
  let frameCount = 0;
  let lastT = performance.now();
  let bucketStart = lastT;
  let bucketMax = 0;
  let lastFrame = 0;
  // Snapshots of the most-recently-committed bucket. The live vmeter
  // reads from these so it advances in lockstep with the history bars
  // instead of jittering at rAF cadence.
  let shownFrameTime = 0;
  let shownHeapPct = 0;
  let longTaskCount = 0;
  let nextRaf = null;

  function commitBucket() {
    const heap = currentHeapPct();
    frames[frameIdx] = bucketMax;
    memHist[frameIdx] = heap;
    shownFrameTime = bucketMax;
    shownHeapPct = heap;
    frameIdx = (frameIdx + 1) % FRAME_BUF;
    frameCount++;
    bucketMax = 0;
    drawAll();
  }

  // Heap fill against the *committed* heap (totalJSHeapSize), not the
  // 4 GB V8 ceiling — committed grows/shrinks with real workload, so
  // the bar actually moves. The hard cap is reported in the stats
  // line for reference.
  function currentHeapPct() {
    const m = /** @type {any} */ (performance).memory;
    if (m && m.totalJSHeapSize) return m.usedJSHeapSize / m.totalJSHeapSize;
    return 0;
  }

  function tick(t) {
    const dt = t - lastT;
    lastT = t;
    lastFrame = dt;
    if (dt > bucketMax) bucketMax = dt;
    while (t - bucketStart >= BUCKET_MS) {
      commitBucket();
      bucketStart += BUCKET_MS;
    }
    nextRaf = proc.rAF(tick);
  }

  // Long Tasks API — main-thread tasks >50ms.
  let longTaskObs = null;
  if (typeof PerformanceObserver === "function") {
    try {
      longTaskObs = new PerformanceObserver((list) => {
        longTaskCount += list.getEntries().length;
      });
      longTaskObs.observe({ entryTypes: ["longtask"] });
      proc.observe(longTaskObs);
    } catch {
      longTaskObs = null;
    }
  }

  // ── Canvas helpers ────────────────────────────────────────────────
  function sizeCanvas(canvas, cssH) {
    const w = canvas.clientWidth || canvas.width;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
  }

  // Vertical bar meter with horizontal grid lines, fills bottom-up.
  function drawVMeter(canvas, pct, color) {
    sizeCanvas(canvas, 96);
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const bh = Math.max(0, Math.min(1, pct)) * h;
    ctx.fillStyle = color;
    ctx.fillRect(2, h - bh, w - 4, bh);
    // Tick lines at 25/50/75% — Task Manager style.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
    ctx.lineWidth = 1;
    for (const r of [0.25, 0.5, 0.75]) {
      const y = h - r * h;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  function drawSpark(canvas, buf, valueToPct, colorFor) {
    sizeCanvas(canvas, 96);
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const n = Math.min(FRAME_BUF, frameCount);
    if (n === 0) return;
    const barW = w / FRAME_BUF;
    for (let i = 0; i < n; i++) {
      const idx = (frameIdx - n + i + FRAME_BUF) % FRAME_BUF;
      const v = buf[idx];
      const r = valueToPct(v);
      const bh = Math.max(0, Math.min(1, r)) * h;
      ctx.fillStyle = colorFor(v);
      ctx.fillRect(i * barW, h - bh, Math.max(1, barW - 0.5), bh);
    }
  }

  // ── CPU drawing ───────────────────────────────────────────────────
  const CPU_MAX_MS = 50;
  function cpuColor(ft) {
    return ft < 20
      ? "rgba(80, 200, 120, 0.75)"
      : ft < 33
        ? "rgba(220, 180, 80, 0.85)"
        : "rgba(220, 80, 80, 0.9)";
  }
  function memColor(pct) {
    return pct < 0.5
      ? "rgba(80, 160, 220, 0.75)"
      : pct < 0.8
        ? "rgba(220, 180, 80, 0.85)"
        : "rgba(220, 80, 80, 0.9)";
  }

  function drawAll() {
    drawVMeter(cpu.vmeter, Math.min(1, shownFrameTime / CPU_MAX_MS), cpuColor(shownFrameTime));
    drawSpark(cpu.spark, frames, (v) => v / CPU_MAX_MS, cpuColor);
    drawVMeter(mem.vmeter, shownHeapPct, memColor(shownHeapPct));
    drawSpark(mem.spark, memHist, (v) => v, memColor);
  }

  // ── Periodic refresh of the numeric strips ────────────────────────
  function refreshNumbers() {
    const cores = navigator.hardwareConcurrency || "?";
    let peak = 0;
    for (let i = 0; i < frameCount && i < FRAME_BUF; i++) {
      if (frames[i] > peak) peak = frames[i];
    }
    const fps = lastFrame > 0 ? 1000 / lastFrame : 0;
    cpu.stats.textContent =
      `frame ${lastFrame.toFixed(1)}ms (${fps.toFixed(0)} fps) · ` +
      `60s peak ${peak.toFixed(1)}ms · ${cores} cores · ` +
      `${longTaskCount} long task${longTaskCount === 1 ? "" : "s"}`;

    const m = /** @type {any} */ (performance).memory;
    if (m && m.totalJSHeapSize) {
      const used = m.usedJSHeapSize;
      const total = m.totalJSHeapSize;
      const limit = m.jsHeapSizeLimit;
      const pct = total ? used / total : 0;
      mem.stats.textContent =
        `${formatBytes(used)} used / ${formatBytes(total)} committed ` +
        `(${(pct * 100).toFixed(1)}%) · ${formatBytes(limit)} cap`;
    } else {
      const dm = /** @type {any} */ (navigator).deviceMemory;
      mem.stats.textContent = dm
        ? `~${dm} GB device memory · JS heap stats unavailable in this browser`
        : "memory stats unavailable in this browser";
    }
  }

  footer.textContent =
    'Live samples · "frame time" measures main-thread responsiveness, not OS CPU';

  nextRaf = proc.rAF(tick);
  drawAll();
  refreshNumbers();
  const numTick = proc.setInterval(refreshNumbers, 500);

  return {
    unmount() {
      if (nextRaf != null) proc.cancelRAF(nextRaf);
      proc.clearInterval(numTick);
      if (longTaskObs) {
        try {
          longTaskObs.disconnect();
        } catch {}
        // Drop from rec.observers — otherwise isAlive() stays true and
        // maybeQuit() can't ever auto-evict the window once Performance
        // has been visited.
        proc.unobserve(longTaskObs);
      }
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

// ── Bus tab ───────────────────────────────────────────────────────────

function mountBusTab(host) {
  const body = el("div", "mon-bus-body");

  const subTabs = document.createElement("cb-tabs");
  subTabs.setAttribute("variant", "subtle");
  for (const [id, label] of [
    ["events", "Events"],
    ["properties", "Properties"],
  ]) {
    const t = document.createElement("cb-tab");
    t.setAttribute("value", id);
    t.textContent = label;
    subTabs.appendChild(t);
  }
  subTabs.addEventListener("tab-change", (e) => switchSub(/** @type {any} */ (e).detail.value));
  body.appendChild(subTabs);

  const subBody = el("div", "mon-bus-subbody");
  body.appendChild(subBody);

  const footer = el("cb-statusbar", "mon-bus-footer");
  body.appendChild(footer);

  host.appendChild(body);

  const log = [];
  let paused = false;
  let filterText = "";
  let activeSub = "events";
  let subEl = null;
  let evtSeq = 0;

  function rowMatchesFilter(evt) {
    return !filterText || evt.topic.toLowerCase().includes(filterText);
  }

  function renderFooter() {
    const d = busDebug();
    const visible = filterText
      ? log.filter((e) => e.topic.toLowerCase().includes(filterText)).length
      : log.length;
    footer.textContent = `${visible}/${log.length} events · ${d.signals.length} signals · ${d.properties.length} properties`;
  }

  function switchSub(id) {
    activeSub = id;
    /** @type {any} */ (subTabs).value = id;
    if (subEl?.unmount) subEl.unmount();
    while (subBody.firstChild) subBody.removeChild(subBody.firstChild);
    if (id === "events") subEl = mountEventsSub(subBody);
    else subEl = mountPropertiesSub(subBody);
    renderFooter();
  }

  function mountEventsSub(parent) {
    const sub = el("div", "mon-events-sub");

    const toolbar = el("div", "mon-bus-toolbar");
    const pauseBtn = iconBtn(paused ? "px-play" : "px-pause", paused ? "Resume" : "Pause", () => {
      paused = !paused;
      setBtnIcon(pauseBtn, paused ? "px-play" : "px-pause", paused ? "Resume" : "Pause");
      pauseBtn.classList.toggle("is-active", paused);
    });
    if (paused) pauseBtn.classList.add("is-active");
    toolbar.appendChild(pauseBtn);

    const clearBtn = iconBtn("px-trash", "Clear", () => {
      log.length = 0;
      selectedId = null;
      rebuild();
      renderDetail();
      renderFooter();
    });
    toolbar.appendChild(clearBtn);

    const filterInput = document.createElement("input");
    filterInput.type = "text";
    filterInput.className = "mon-bus-filter";
    filterInput.placeholder = "filter topic…";
    filterInput.spellcheck = false;
    filterInput.value = filterText;
    filterInput.addEventListener("input", () => {
      filterText = filterInput.value.trim().toLowerCase();
      rebuild();
      renderFooter();
    });
    toolbar.appendChild(filterInput);

    sub.appendChild(toolbar);

    // Two-pane split (log + detail sidebar). Same pattern as the
    // Network → Messages tab — selecting a row highlights it and
    // surfaces the full payload on the right.
    const split = el("div", "cb-detail-split mon-bus-events-split");
    const logList = el("div", "mon-bus-log cb-selectable");
    const detailPanel = el("pre", "mon-bus-detail-panel cb-selectable");
    split.appendChild(logList);
    split.appendChild(detailPanel);
    sub.appendChild(split);
    parent.appendChild(sub);

    let selectedId = null;

    function selectEvent(evt) {
      selectedId = evt?.id ?? null;
      for (const r of logList.children) {
        r.classList.toggle("is-selected", Number(r.dataset.evtId) === selectedId);
      }
      renderDetail();
    }

    function renderDetail() {
      const evt = selectedId == null ? null : log.find((e) => e.id === selectedId);
      if (!evt) {
        detailPanel.textContent = "(select an event)";
        detailPanel.classList.add("is-empty");
        return;
      }
      detailPanel.classList.remove("is-empty");
      detailPanel.textContent = formatPayload(evt.payload);
    }

    function makeRow(evt) {
      const row = buildLogRow(evt, selectEvent);
      if (evt.id === selectedId) row.classList.add("is-selected");
      return row;
    }

    function rebuild() {
      const atBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
      while (logList.firstChild) logList.removeChild(logList.firstChild);
      for (const evt of log) {
        if (rowMatchesFilter(evt)) logList.appendChild(makeRow(evt));
      }
      if (atBottom) logList.scrollTop = logList.scrollHeight;
      renderDetail();
    }

    function append(evt) {
      if (!rowMatchesFilter(evt)) return;
      const atBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
      logList.appendChild(makeRow(evt));
      while (logList.childElementCount > LOG_CAP) {
        logList.removeChild(logList.firstChild);
      }
      if (atBottom) logList.scrollTop = logList.scrollHeight;
    }

    rebuild();
    return { append, unmount() {} };
  }

  function mountPropertiesSub(parent) {
    const sub = el("div", "mon-props-sub");
    const split = el("div", "cb-detail-split mon-bus-props-split");
    const propsList = el("div", "mon-bus-props");
    const detailPanel = el("pre", "mon-bus-detail-panel cb-selectable");
    split.appendChild(propsList);
    split.appendChild(detailPanel);
    sub.appendChild(split);
    parent.appendChild(sub);

    let selectedTopic = null;

    function selectTopic(topic) {
      selectedTopic = topic;
      for (const r of propsList.children) {
        r.classList.toggle("is-selected", r.dataset.topic === selectedTopic);
      }
      renderDetail();
    }

    function renderDetail() {
      if (!selectedTopic) {
        detailPanel.textContent = "(select a property)";
        detailPanel.classList.add("is-empty");
        return;
      }
      const snap = snapshotProperties();
      if (!(selectedTopic in snap)) {
        detailPanel.textContent = "(property no longer registered)";
        detailPanel.classList.add("is-empty");
        return;
      }
      detailPanel.classList.remove("is-empty");
      detailPanel.textContent = formatPayload(snap[selectedTopic]);
    }

    function refresh() {
      const snap = snapshotProperties();
      const topics = Object.keys(snap).sort();
      const existing = new Map();
      for (const row of propsList.children) {
        if (row.dataset.topic) existing.set(row.dataset.topic, row);
      }
      if (topics.length === 0) {
        while (propsList.firstChild) propsList.removeChild(propsList.firstChild);
        propsList.appendChild(el("cb-empty", "mon-bus-prop-empty", "(no properties registered)"));
        renderDetail();
        return;
      }
      const empty = propsList.querySelector(".mon-bus-prop-empty");
      if (empty) empty.remove();
      let cursor = 0;
      const touched = new Set();
      for (const topic of topics) {
        touched.add(topic);
        let row = existing.get(topic);
        if (!row) {
          row = buildPropRow(topic, snap[topic], selectTopic);
          if (topic === selectedTopic) row.classList.add("is-selected");
          const ref = propsList.children[cursor] || null;
          propsList.insertBefore(row, ref);
        } else {
          const valEl = row.querySelector(".mon-bus-prop-value");
          if (valEl) valEl.textContent = previewPayload(snap[topic]);
        }
        cursor++;
      }
      for (const [topic, row] of existing) {
        if (!touched.has(topic)) row.remove();
      }
      renderDetail();
    }

    refresh();
    return { refresh, unmount() {} };
  }

  const unsubAny = onAny((topic, payload, kind) => {
    if (paused) return;
    const evt = { id: ++evtSeq, ts: performance.now(), topic, payload, kind };
    log.push(evt);
    if (log.length > LOG_CAP) log.shift();
    if (activeSub === "events" && subEl?.append) subEl.append(evt);
    if (activeSub === "properties" && kind === "property" && subEl?.refresh) subEl.refresh();
    renderFooter();
  });
  const disposeTeardown = proc.registerTeardown(() => {
    try {
      unsubAny();
    } catch {}
  });

  switchSub("events");

  return {
    unmount() {
      try {
        unsubAny();
      } catch {}
      disposeTeardown();
      if (subEl?.unmount) subEl.unmount();
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

// ── Network tab ───────────────────────────────────────────────────────

function mountNetworkTab(host) {
  const body = el("div", "mon-net-body");

  const subTabs = document.createElement("cb-tabs");
  subTabs.setAttribute("variant", "subtle");
  for (const [id, label] of [
    ["status", "Status"],
    ["messages", "Messages"],
  ]) {
    const t = document.createElement("cb-tab");
    t.setAttribute("value", id);
    t.textContent = label;
    subTabs.appendChild(t);
  }
  subTabs.addEventListener("tab-change", (e) => switchSub(/** @type {any} */ (e).detail.value));
  body.appendChild(subTabs);

  const subBody = el("div", "mon-bus-subbody");
  body.appendChild(subBody);

  const footer = el("cb-statusbar", "mon-bus-footer");
  body.appendChild(footer);

  host.appendChild(body);

  const log = getMessageLog();
  let paused = false;
  let filterText = "";
  let activeSub = "status";
  let subEl = null;

  function rowMatchesFilter(evt) {
    if (!filterText) return true;
    const f = filterText;
    if (evt.action && evt.action.toLowerCase().includes(f)) return true;
    if (evt.roomId && evt.roomId.toLowerCase().includes(f)) return true;
    if (evt.peerId && String(evt.peerId).toLowerCase().includes(f)) return true;
    if (evt.direction === f) return true;
    return false;
  }

  function renderFooter() {
    const stats = peerStatsProp.get();
    const visible = filterText ? log.filter(rowMatchesFilter).length : log.length;
    footer.textContent =
      `${stats.peerCount} peer${stats.peerCount === 1 ? "" : "s"} · ` +
      `${stats.roomCount} room${stats.roomCount === 1 ? "" : "s"} · ` +
      `${visible}/${log.length} messages · ` +
      `tx ${stats.txMsgs} · rx ${stats.rxMsgs}`;
  }

  function switchSub(id) {
    activeSub = id;
    /** @type {any} */ (subTabs).value = id;
    if (subEl?.unmount) subEl.unmount();
    while (subBody.firstChild) subBody.removeChild(subBody.firstChild);
    if (id === "status") subEl = mountStatusSub(subBody);
    else subEl = mountMessagesSub(subBody);
    renderFooter();
  }

  function mountStatusSub(parent) {
    const sub = el("div", "mon-net-status-sub");

    const summary = el("div", "mon-net-stats-summary");
    sub.appendChild(summary);

    sub.appendChild(el("div", "mon-net-stats-title", "Connections"));
    const list = el("div", "mon-net-conns");
    sub.appendChild(list);

    sub.appendChild(el("div", "mon-net-stats-title", "Per-action breakdown"));
    const breakdownTable = createTableElement();
    breakdownTable.classList.add("mon-net-breakdown");
    breakdownTable.persist = "internals.network.breakdown";
    breakdownTable.columns = [
      { id: "action", header: "Action", accessor: (r) => r.action, sortable: true, width: 200 },
      {
        id: "tx",
        header: "TX",
        accessor: (r) => r.tx,
        sortable: true,
        width: 70,
        align: "right",
      },
      {
        id: "rx",
        header: "RX",
        accessor: (r) => r.rx,
        sortable: true,
        width: 70,
        align: "right",
      },
      {
        id: "txBytes",
        header: "TX bytes",
        accessor: (r) => r.txBytes,
        sortable: true,
        width: 90,
        align: "right",
        cell: (r) => formatBytes(r.txBytes),
      },
      {
        id: "rxBytes",
        header: "RX bytes",
        accessor: (r) => r.rxBytes,
        sortable: true,
        width: 90,
        align: "right",
        cell: (r) => formatBytes(r.rxBytes),
      },
    ];
    sub.appendChild(breakdownTable);

    parent.appendChild(sub);

    function renderSummary() {
      const stats = peerStatsProp.get();
      const conn = /** @type {any} */ (navigator).connection;
      while (summary.firstChild) summary.removeChild(summary.firstChild);
      const cells = [
        ["Status", navigator.onLine ? "online" : "offline"],
        ["Type", conn?.effectiveType || "—"],
        ["Downlink", conn?.downlink ? `${conn.downlink} Mbps` : "—"],
        ["RTT", conn?.rtt ? `${conn.rtt} ms` : "—"],
        ["Peers", String(stats.peerCount)],
        ["Rooms", String(stats.roomCount)],
        ["TX msgs", String(stats.txMsgs)],
        ["RX msgs", String(stats.rxMsgs)],
        ["TX bytes", formatBytes(stats.txBytes)],
        ["RX bytes", formatBytes(stats.rxBytes)],
      ];
      for (const [k, v] of cells) {
        const cell = el("div", "cb-stat");
        cell.appendChild(el("div", "cb-stat-label", k));
        cell.appendChild(el("div", "cb-stat-value", v));
        summary.appendChild(cell);
      }
    }

    function renderConns() {
      const conns = getConnections();
      while (list.firstChild) list.removeChild(list.firstChild);
      if (conns.length === 0) {
        list.appendChild(el("cb-empty", "mon-net-empty", "No rooms joined."));
        return;
      }
      for (const c of conns) {
        const card = el("div", "mon-net-conn");
        const head = el("div", "mon-net-conn-head");
        head.appendChild(el("span", "mon-net-conn-room", c.roomId));
        head.appendChild(
          el(
            "span",
            "mon-net-conn-meta",
            `${c.peers.length} peer${c.peers.length === 1 ? "" : "s"} · joined ${formatAgo(c.joinedAt)}`,
          ),
        );
        card.appendChild(head);
        if (c.peers.length > 0) {
          const peerList = el("div", "mon-net-peers");
          for (const p of c.peers) {
            peerList.appendChild(el("div", "mon-net-peer cb-selectable", p));
          }
          card.appendChild(peerList);
        }
        list.appendChild(card);
      }
    }

    function renderBreakdown() {
      const byAction = new Map();
      for (const m of log) {
        const k = m.action || "(none)";
        let r = byAction.get(k);
        if (!r) {
          r = { action: k, tx: 0, rx: 0, txBytes: 0, rxBytes: 0 };
          byAction.set(k, r);
        }
        if (m.direction === "tx") {
          r.tx++;
          r.txBytes += m.size;
        } else {
          r.rx++;
          r.rxBytes += m.size;
        }
      }
      const rows = [...byAction.values()].sort((a, b) => b.tx + b.rx - (a.tx + a.rx));
      breakdownTable.data = rows;
    }

    function refresh() {
      renderSummary();
      renderConns();
      renderBreakdown();
    }
    refresh();
    return { refresh, unmount() {} };
  }

  function mountMessagesSub(parent) {
    const sub = el("div", "mon-events-sub");

    const toolbar = el("div", "mon-bus-toolbar");
    const pauseBtn = iconBtn(paused ? "px-play" : "px-pause", paused ? "Resume" : "Pause", () => {
      paused = !paused;
      setBtnIcon(pauseBtn, paused ? "px-play" : "px-pause", paused ? "Resume" : "Pause");
      pauseBtn.classList.toggle("is-active", paused);
    });
    if (paused) pauseBtn.classList.add("is-active");
    toolbar.appendChild(pauseBtn);

    const clearBtn = iconBtn("px-trash", "Clear", () => {
      log.length = 0;
      clearMessageLog();
      selectedId = null;
      rebuild();
      renderDetail();
      renderFooter();
    });
    toolbar.appendChild(clearBtn);

    const filterInput = document.createElement("input");
    filterInput.type = "text";
    filterInput.className = "mon-bus-filter";
    filterInput.placeholder = "filter action / room / peer / tx|rx…";
    filterInput.spellcheck = false;
    filterInput.value = filterText;
    filterInput.addEventListener("input", () => {
      filterText = filterInput.value.trim().toLowerCase();
      rebuild();
      renderFooter();
    });
    toolbar.appendChild(filterInput);

    sub.appendChild(toolbar);

    const split = el("div", "cb-detail-split mon-net-messages-split");
    const logList = el("div", "mon-net-log cb-selectable");
    const detailPanel = el("pre", "mon-net-detail-panel cb-selectable");
    split.appendChild(logList);
    split.appendChild(detailPanel);
    sub.appendChild(split);
    parent.appendChild(sub);

    let selectedId = null;

    function selectEnvelope(envelope) {
      selectedId = envelope?.id ?? null;
      for (const r of logList.children) {
        r.classList.toggle("is-selected", Number(r.dataset.envId) === selectedId);
      }
      renderDetail();
    }

    function renderDetail() {
      const evt = selectedId == null ? null : log.find((e) => e.id === selectedId);
      if (!evt) {
        detailPanel.textContent = "(select a message)";
        detailPanel.classList.add("is-empty");
        return;
      }
      detailPanel.classList.remove("is-empty");
      detailPanel.textContent = formatPayload(evt.payload);
    }

    function makeRow(evt) {
      const row = buildNetLogRow(evt, selectEnvelope);
      if (evt.id === selectedId) row.classList.add("is-selected");
      return row;
    }

    function rebuild() {
      const atBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
      while (logList.firstChild) logList.removeChild(logList.firstChild);
      for (const evt of log) {
        if (rowMatchesFilter(evt)) logList.appendChild(makeRow(evt));
      }
      if (atBottom) logList.scrollTop = logList.scrollHeight;
      renderDetail();
    }

    function append(evt) {
      if (!rowMatchesFilter(evt)) return;
      const atBottom = logList.scrollHeight - logList.scrollTop - logList.clientHeight < 24;
      logList.appendChild(makeRow(evt));
      while (logList.childElementCount > NET_LOG_CAP) {
        logList.removeChild(logList.firstChild);
      }
      if (atBottom) logList.scrollTop = logList.scrollHeight;
    }

    rebuild();
    return { append, unmount() {} };
  }

  const unsubMsg = proc.onBus(TOPIC_NETWORK_MESSAGE, (envelope) => {
    if (paused) return;
    log.push(envelope);
    if (log.length > NET_LOG_CAP) log.shift();
    if (activeSub === "messages" && subEl?.append) subEl.append(envelope);
    if (activeSub === "status" && subEl?.refresh) subEl.refresh();
    renderFooter();
  });
  const unsubStats = peerStatsProp.on(() => {
    if (activeSub === "status" && subEl?.refresh) subEl.refresh();
    renderFooter();
  });
  // Register with proc so killApp can release the subscription even
  // when the cooperative unmount path doesn't run.
  proc.registerTeardown(unsubStats);
  const tick = proc.setInterval(() => {
    if (activeSub === "status" && subEl?.refresh) subEl.refresh();
  }, 1000);
  const refreshStatus = () => {
    if (activeSub === "status" && subEl?.refresh) subEl.refresh();
  };
  const offOnline = proc.addListener(window, "online", refreshStatus);
  const offOffline = proc.addListener(window, "offline", refreshStatus);
  let offConn = () => {};
  const conn = /** @type {any} */ (navigator).connection;
  if (conn?.addEventListener) {
    offConn = proc.addListener(conn, "change", refreshStatus);
  }

  switchSub("status");

  return {
    unmount() {
      try {
        unsubMsg();
      } catch {}
      try {
        unsubStats();
      } catch {}
      try {
        offOnline();
      } catch {}
      try {
        offOffline();
      } catch {}
      try {
        offConn();
      } catch {}
      proc.clearInterval(tick);
      if (subEl?.unmount) subEl.unmount();
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

// ── Catalog tab ───────────────────────────────────────────────────────

function mountCatalogTab(host) {
  const body = el("div", "mon-apps-body");

  const subTabs = document.createElement("cb-tabs");
  subTabs.setAttribute("variant", "subtle");
  for (const [id, label] of [
    ["apps", "Apps"],
    ["types", "File types"],
    ["schemes", "URL schemes"],
  ]) {
    const t = document.createElement("cb-tab");
    t.setAttribute("value", id);
    t.textContent = label;
    subTabs.appendChild(t);
  }
  subTabs.addEventListener("tab-change", (e) => switchSub(/** @type {any} */ (e).detail.value));
  body.appendChild(subTabs);

  const subBody = el("div", "mon-bus-subbody");
  body.appendChild(subBody);

  const footer = el("cb-statusbar", "mon-bus-footer");
  body.appendChild(footer);

  host.appendChild(body);

  let subEl = null;

  function renderFooter() {
    const appCount = Object.keys(APPS).length;
    const typeCount = collectFileTypeHandlers().size;
    const schemeCount = listSchemes().length;
    footer.textContent =
      `${appCount} app${appCount === 1 ? "" : "s"} · ` +
      `${typeCount} file type${typeCount === 1 ? "" : "s"} · ` +
      `${schemeCount} URL scheme${schemeCount === 1 ? "" : "s"}`;
  }

  function switchSub(id) {
    /** @type {any} */ (subTabs).value = id;
    if (subEl?.unmount) subEl.unmount();
    while (subBody.firstChild) subBody.removeChild(subBody.firstChild);
    if (id === "apps") subEl = mountAppsSub(subBody);
    else if (id === "types") subEl = mountFileTypesSub(subBody);
    else subEl = mountSchemesSub(subBody);
  }

  switchSub("apps");
  renderFooter();

  return {
    unmount() {
      if (subEl?.unmount) subEl.unmount();
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

function mountAppsSub(parent) {
  const table = createTableElement();
  table.persist = "internals.catalog.apps";
  table.columns = [
    {
      id: "icon",
      header: "",
      sortable: false,
      resizable: false,
      width: 32,
      cell: (r) => (r.icon ? createIconSpan(r.icon, "mon-icon") : ""),
    },
    {
      id: "id",
      header: "ID",
      accessor: (r) => r.id,
      sortable: true,
      width: 160,
      cell: (r) => {
        const b = el("button", "mon-apps-launch", r.id);
        b.type = "button";
        tooltip(b, `Launch ${r.id}`);
        b.addEventListener("click", () => {
          openApp(r.id);
        });
        return b;
      },
    },
    { id: "label", header: "Label", accessor: (r) => r.label || "", sortable: true, width: 160 },
    { id: "kind", header: "Kind", accessor: (r) => r.kind || "", sortable: true, width: 90 },
    {
      id: "cat",
      header: "Category",
      accessor: (r) => r.category || "",
      sortable: true,
      width: 110,
    },
    { id: "opens", header: "Opens", accessor: (r) => r.opensStr, sortable: true, width: 140 },
    {
      id: "schemes",
      header: "Schemes",
      accessor: (r) => r.schemesStr,
      sortable: true,
      width: 140,
    },
  ];
  table.data = Object.keys(APPS)
    .sort()
    .map((id) => {
      const app = APPS[id];
      return {
        id,
        icon: app.icon || null,
        label: app.label,
        kind: app.kind,
        category: app.category,
        opensStr: Array.isArray(app.opens) ? app.opens.join(", ") : "",
        schemesStr: explicitSchemes(app),
      };
    });
  parent.appendChild(table);
  return { unmount() {} };
}

function mountFileTypesSub(parent) {
  const table = createTableElement();
  table.persist = "internals.catalog.types";
  table.columns = [
    { id: "type", header: "Type", accessor: (r) => r.type, sortable: true, width: 140 },
    { id: "handler", header: "Handler", accessor: (r) => r.handler, sortable: true, width: 180 },
    { id: "others", header: "Also opens", accessor: (r) => r.others, sortable: true, width: 240 },
  ];
  const handlers = collectFileTypeHandlers();
  table.data = [...handlers.keys()].sort().map((type) => {
    const ids = handlers.get(type);
    return { type, handler: ids[0], others: ids.slice(1).join(", ") };
  });
  parent.appendChild(table);
  return { unmount() {} };
}

function mountSchemesSub(parent) {
  const table = createTableElement();
  table.persist = "internals.catalog.schemes";
  table.columns = [
    { id: "scheme", header: "Scheme", accessor: (r) => r.scheme, sortable: true, width: 140 },
    { id: "handler", header: "Handler", accessor: (r) => r.handler, sortable: true, width: 180 },
    { id: "source", header: "Source", accessor: (r) => r.source, sortable: true, width: 120 },
  ];
  table.data = listSchemes()
    .sort()
    .map((scheme) => {
      const appId = appForScheme(scheme);
      const explicit = appId && schemeIsExplicit(APPS[appId], scheme);
      return {
        scheme: scheme + ":",
        handler: appId || "",
        source: explicit ? "declared" : "implicit",
      };
    });
  parent.appendChild(table);
  return { unmount() {} };
}

// ── VFS tab ───────────────────────────────────────────────────────────

function mountVfsTab(host) {
  const body = el("div", "mon-apps-body");

  // Storage usage header — navigator.storage.estimate() reports the
  // origin's quota and bytes-in-use across IndexedDB + caches. The VFS
  // sits in IndexedDB, so this is effectively the VFS footprint.
  const storWrap = el("div", "cb-panel mon-vfs-storage");
  storWrap.appendChild(el("div", "cb-panel-title", "Storage usage"));
  const storBar = el("div", "mon-vfs-bar");
  const storFill = el("div", "mon-vfs-bar-fill");
  storBar.appendChild(storFill);
  storWrap.appendChild(storBar);
  const storStats = el("div", "mon-perf-stats cb-selectable", "—");
  storWrap.appendChild(storStats);
  body.appendChild(storWrap);

  const mounts = listVfsMounts()
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path));
  const table = createTableElement();
  table.persist = "internals.vfs";
  table.columns = [
    { id: "path", header: "Path", accessor: (r) => r.path, sortable: true, width: 280 },
    { id: "backend", header: "Backend", accessor: (r) => r.backend, sortable: true, width: 140 },
    {
      id: "writable",
      header: "Writable",
      accessor: (r) => r.writable,
      sortable: true,
      width: 120,
    },
  ];
  table.data = mounts;
  body.appendChild(table);

  const footer = el("cb-statusbar", "mon-bus-footer");
  const backendCount = mounts.filter((m) => m.backend !== "listing").length;
  const listingCount = mounts.length - backendCount;
  footer.textContent = `${mounts.length} mount${mounts.length === 1 ? "" : "s"} · ${backendCount} backend · ${listingCount} listing`;
  body.appendChild(footer);

  host.appendChild(body);

  async function refreshStorage() {
    if (!navigator.storage?.estimate) {
      storBar.style.display = "none";
      storStats.textContent = "storage estimate unavailable in this browser";
      return;
    }
    try {
      const est = await navigator.storage.estimate();
      const used = est.usage || 0;
      const quota = est.quota || 0;
      const pct = quota ? used / quota : 0;
      storBar.style.display = "";
      storFill.style.width = (pct * 100).toFixed(2) + "%";
      storStats.textContent = `${formatBytes(used)} / ${formatBytes(quota)} (${(pct * 100).toFixed(2)}%)`;
    } catch (e) {
      storBar.style.display = "none";
      storStats.textContent = "storage estimate failed: " + e.message;
    }
  }
  refreshStorage();
  const storTick = proc.setInterval(refreshStorage, 5000);

  return {
    unmount() {
      proc.clearInterval(storTick);
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}

// ── Registry tab ──────────────────────────────────────────────────────

function mountRegistryTab(host) {
  const state = {
    selectionKind: null,
    selectionKey: null,
    selectionPath: null,
    editing: false,
    tree: null, // Map-tree built from localStorage keys
  };

  const body = el("div", "mon-reg-body");

  const toolbar = el("div", "mon-reg-toolbar");
  for (const [action, label] of [
    ["new", "New Key"],
    ["delete", "Delete"],
    ["refresh", "Refresh"],
  ]) {
    const b = el("button", "mon-btn", label);
    b.type = "button";
    b.dataset.action = action;
    toolbar.appendChild(b);
  }
  const countEl = el("div", "mon-reg-count");
  toolbar.appendChild(countEl);
  body.appendChild(toolbar);
  const delBtn = toolbar.querySelector('[data-action="delete"]');

  const panes = el("div", "mon-reg-panes");
  const treeEl = /** @type {any} */ (document.createElement("cb-tree"));
  treeEl.classList.add("mon-reg-tree");
  panes.appendChild(treeEl);
  const detailPane = el("div", "mon-reg-detail");
  panes.appendChild(detailPane);
  body.appendChild(panes);

  host.appendChild(body);

  treeEl.addEventListener("tree-select", (e) => {
    const { id, kind } = /** @type {any} */ (e).detail;
    if (kind === "branch") selectBranch(id);
    else selectLeaf(id);
  });

  function readKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k != null) keys.push(k);
    }
    return keys.sort();
  }
  function pickSep(s) {
    if (s.includes(".")) return ".";
    if (s.includes(":")) return ":";
    if (s.includes("/")) return "/";
    return null;
  }
  function buildTree(items) {
    const node = { branches: new Map(), leaves: [] };
    const groups = new Map();
    for (const it of items) {
      const sep = pickSep(it.remainder);
      if (!sep) {
        node.leaves.push(it.fullKey);
        continue;
      }
      const idx = it.remainder.indexOf(sep);
      const head = it.remainder.slice(0, idx);
      const tail = it.remainder.slice(idx + 1);
      if (!groups.has(head)) groups.set(head, []);
      groups.get(head).push({ fullKey: it.fullKey, remainder: tail });
    }
    for (const name of [...groups.keys()].sort()) {
      node.branches.set(name, buildTree(groups.get(name)));
    }
    node.leaves.sort();
    return node;
  }
  function leafCount(node) {
    let n = node.leaves.length;
    for (const b of node.branches.values()) n += leafCount(b);
    return n;
  }
  function leavesUnder(root, branchPath) {
    const out = [];
    if (!branchPath) {
      collectLeaves(root, out);
      return out.sort();
    }
    const segs = branchPath.split("|");
    let cur = root;
    for (const s of segs) {
      cur = cur?.branches.get(s);
      if (!cur) return [];
    }
    collectLeaves(cur, out);
    return out.sort();
  }
  function collectLeaves(node, out) {
    for (const l of node.leaves) out.push(l);
    for (const b of node.branches.values()) collectLeaves(b, out);
  }

  function renderTree() {
    const keys = readKeys();
    state.tree = buildTree(keys.map((k) => ({ fullKey: k, remainder: k })));
    countEl.textContent = `${keys.length} key${keys.length === 1 ? "" : "s"}`;
    treeEl.nodes = toCbTreeNodes(state.tree, "");
    treeEl.value =
      state.selectionKind === "leaf"
        ? state.selectionKey
        : state.selectionKind === "branch"
          ? state.selectionPath
          : null;
    delBtn.disabled = state.selectionKind !== "leaf";
  }

  // Convert the localStorage Map-tree into cb-tree's flat array of
  // nodes. Branches use the |-joined path as their id (the same
  // shape Internals already stores in selectionPath); leaves use the
  // raw localStorage key.
  function toCbTreeNodes(node, pathId) {
    const out = [];
    for (const [name, child] of node.branches) {
      const childPath = pathId ? `${pathId}|${name}` : name;
      out.push({
        id: childPath,
        label: name,
        count: leafCount(child),
        children: toCbTreeNodes(child, childPath),
      });
    }
    for (const leafKey of node.leaves) {
      out.push({
        id: leafKey,
        label: displayLeafLabel(leafKey, pathId),
        title: leafKey,
      });
    }
    return out;
  }

  function displayLeafLabel(fullKey, branchPathId) {
    if (!branchPathId) return fullKey;
    const segs = branchPathId.split("|");
    let s = fullKey;
    for (const seg of segs) {
      const idx = s.indexOf(seg);
      if (idx !== 0) break;
      s = s.slice(seg.length);
      if (s[0] === "." || s[0] === ":" || s[0] === "/") s = s.slice(1);
    }
    return s || fullKey;
  }

  function selectLeaf(key) {
    state.selectionKind = "leaf";
    state.selectionKey = key;
    state.selectionPath = null;
    state.editing = false;
    renderTree();
    renderDetail();
  }
  function selectBranch(path) {
    state.selectionKind = "branch";
    state.selectionPath = path;
    state.selectionKey = null;
    state.editing = false;
    renderTree();
    renderDetail();
  }

  function tryParseJson(s) {
    if (typeof s !== "string") return undefined;
    const t = s.trim();
    if (!t) return undefined;
    const first = t[0];
    if (
      first !== "{" &&
      first !== "[" &&
      first !== '"' &&
      !(t === "true" || t === "false" || t === "null") &&
      !/^-?\d/.test(t)
    )
      return undefined;
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  }

  function renderDetail() {
    while (detailPane.firstChild) detailPane.removeChild(detailPane.firstChild);
    if (state.selectionKind === "branch") return renderBranchDetail();
    if (state.selectionKind === "leaf") return renderLeafDetail();
    detailPane.appendChild(el("cb-empty", "mon-reg-empty", "Select a key to view its value."));
  }
  function renderBranchDetail() {
    detailPane.appendChild(
      el("div", "mon-reg-keypath", state.selectionPath.split("|").join(" › ")),
    );
    const leaves = leavesUnder(state.tree, state.selectionPath);
    detailPane.appendChild(
      el(
        "div",
        "mon-reg-meta",
        `${leaves.length} key${leaves.length === 1 ? "" : "s"} under this branch`,
      ),
    );
    const list = el("ul", "mon-reg-branch-list");
    for (const k of leaves) {
      const li = el("li", null, k);
      li.title = k;
      li.addEventListener("click", () => selectLeaf(k));
      list.appendChild(li);
    }
    detailPane.appendChild(list);
  }
  function renderLeafDetail() {
    const key = state.selectionKey;
    const raw = localStorage.getItem(key);
    detailPane.appendChild(el("div", "mon-reg-keypath", key));
    if (raw == null) {
      detailPane.appendChild(el("div", "mon-reg-meta", "(key no longer exists)"));
      return;
    }
    detailPane.appendChild(el("div", "mon-reg-meta", `${raw.length.toLocaleString()} chars`));

    if (state.editing) {
      const ta = document.createElement("textarea");
      ta.className = "mon-reg-edit";
      ta.value = raw;
      ta.spellcheck = false;
      detailPane.appendChild(ta);
      const actions = el("div", "cb-actions mon-reg-actions");
      const save = el("button", "mon-btn", "Save");
      save.type = "button";
      save.addEventListener("click", async () => {
        try {
          localStorage.setItem(key, ta.value);
        } catch (err) {
          await alertDialog(`Failed to save: ${err.message}`, { title: "Error" });
          return;
        }
        state.editing = false;
        refresh();
      });
      actions.appendChild(save);
      const cancel = el("button", "mon-btn", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => {
        state.editing = false;
        renderDetail();
      });
      actions.appendChild(cancel);
      detailPane.appendChild(actions);
      proc.setTimeout(() => ta.focus(), 0);
      return;
    }

    const pre = el("pre", "mon-reg-value");
    if (raw.length > REG_LARGE_THRESHOLD) {
      pre.textContent = `(large value — ${raw.length.toLocaleString()} chars; click Edit to inspect)`;
    } else {
      const parsed = tryParseJson(raw);
      pre.textContent = parsed !== undefined ? JSON.stringify(parsed, null, 2) : raw;
    }
    detailPane.appendChild(pre);
    const actions = el("div", "cb-actions mon-reg-actions");
    const edit = el("button", "mon-btn", "Edit");
    edit.type = "button";
    edit.addEventListener("click", () => {
      state.editing = true;
      renderDetail();
    });
    actions.appendChild(edit);
    detailPane.appendChild(actions);
  }

  function refresh() {
    if (state.selectionKind === "leaf" && localStorage.getItem(state.selectionKey) == null) {
      state.selectionKind = null;
      state.selectionKey = null;
      state.editing = false;
    }
    renderTree();
    renderDetail();
  }

  async function onNewKey() {
    const trimmed = await promptDialog("New key (full path):", {
      title: "New key",
      okLabel: "Create",
    });
    if (!trimmed) return;
    if (
      localStorage.getItem(trimmed) != null &&
      !(await confirmDialog(`Key "${trimmed}" already exists. Overwrite with empty value?`))
    )
      return;
    try {
      localStorage.setItem(trimmed, "");
    } catch (err) {
      await alertDialog(`Failed to create key: ${err.message}`, { title: "Error" });
      return;
    }
    expandAncestorsFor(trimmed);
    selectLeaf(trimmed);
    refresh();
  }
  function expandAncestorsFor(key) {
    let remainder = key;
    let pathId = "";
    while (true) {
      const sep = pickSep(remainder);
      if (!sep) break;
      const idx = remainder.indexOf(sep);
      const head = remainder.slice(0, idx);
      pathId = pathId ? `${pathId}|${head}` : head;
      treeEl.expand(pathId);
      remainder = remainder.slice(idx + 1);
    }
  }
  async function onDelete() {
    if (state.selectionKind !== "leaf") return;
    const key = state.selectionKey;
    if (
      !(await confirmDialog(`Delete key "${key}"? This cannot be undone.`, {
        title: "Delete key",
        okLabel: "Delete",
      }))
    )
      return;
    try {
      localStorage.removeItem(key);
    } catch (err) {
      await alertDialog(`Failed to delete: ${err.message}`, { title: "Error" });
      return;
    }
    state.selectionKind = null;
    state.selectionKey = null;
    state.editing = false;
    refresh();
  }

  toolbar.addEventListener("click", (e) => {
    const b = e.target.closest(".mon-btn");
    if (!b) return;
    switch (b.dataset.action) {
      case "new":
        onNewKey();
        break;
      case "delete":
        onDelete();
        break;
      case "refresh":
        refresh();
        break;
    }
  });

  const storageDispose = proc.addListener(window, "storage", () => {
    if (state.editing) {
      renderTree();
      return;
    }
    refresh();
  });

  refresh();

  return {
    unmount() {
      try {
        storageDispose();
      } catch {}
      while (host.firstChild) host.removeChild(host.firstChild);
    },
  };
}
