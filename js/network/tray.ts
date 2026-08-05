// YoreNet's always-on chrome: the tray icon (state glyph, click/context menu)
// and the toasts that narrate a dial (progress while connecting, a Retry toast
// when one fails). Split out of the fabric in issue #843 — this file knows
// about widgets and never about Trystero; js/network/index.ts is the reverse.
//
// It subscribes to the fabric's bus signals (networkState, peerStatsProp,
// TOPIC_NETWORK_PROGRESS, TOPIC_NETWORK_ACTIVITY) and drives the fabric only
// through its public API (ensureOnline / disconnect / cancelConnect).
//
// The Status window is loaded LAZILY (first time the user opens it), so the
// boot graph — main.ts statically imports this module — never pulls the
// toolkit in. Same discipline as the fabric's own `swControlled` note.

import {
  add as addTray,
  update as updateTray,
  flashActivity as flashTrayActivity,
} from "../taskbar/tray.ts";
import { notify, notifyProgress } from "../notify.ts";
import { on as busOn } from "../bus.ts";
import { MenuItem } from "../../sdk/gui/menu.ts";
import {
  ensureOnline,
  disconnect,
  cancelConnect,
  getState,
  getLastError,
  getPeerStats,
  networkState,
  peerStatsProp,
  TOPIC_NETWORK_ACTIVITY,
  TOPIC_NETWORK_PROGRESS,
  type NetworkProgress,
} from "./index.ts";

// Dynamic import: this module is in main.ts's pre-swControlled boot graph, so
// a static import of the .ts menu engine would break the first uncontrolled
// page load — see main.ts's `swControlled` comment.
function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

// ── Tray icon ───────────────────────────────────────────────────────────

const TRAY_ID = "network";
const GLYPH_PER_STATE: Record<string, { icon: string; attention: boolean }> = {
  offline: { icon: "px-modem", attention: false },
  connecting: { icon: "px-modem", attention: false },
  // online uses signal-strength based on peer count — see below.
};
const LABEL_PER_STATE: Record<string, string> = {
  offline: "YoreNet — offline",
  connecting: "YoreNet — connecting…",
};

// Map peer count → cellular-signal glyph.
//   0 peers : signal-0 (relay-reachable, nobody else around)
//   1 peer  : signal-2 (paired)
//   2+ peers: signal-3 (full)
function signalIconForPeers(peers: number) {
  if (peers >= 2) return "px-cellular-signal-3";
  if (peers >= 1) return "px-cellular-signal-2";
  return "px-cellular-signal-0";
}

function updateTrayForState() {
  const state = getState();
  let icon,
    label,
    attention = false;
  if (state === "online") {
    const { peerCount } = getPeerStats();
    icon = signalIconForPeers(peerCount);
    label =
      peerCount === 0
        ? "YoreNet — online (no peers found yet)"
        : `YoreNet — online (${peerCount} peer${peerCount === 1 ? "" : "s"})`;
  } else {
    const cfg = GLYPH_PER_STATE[state] || GLYPH_PER_STATE.offline;
    icon = cfg.icon;
    attention = cfg.attention;
    label = LABEL_PER_STATE[state];
  }
  updateTray(TRAY_ID, { icon, attention, label });
}

// ── Status window (lazy) ────────────────────────────────────────────────
//
// Held only once the user has actually opened Status. Until then the module
// is never fetched, and "is Status open?" is trivially false — which is all
// the fail-toast gate below needs.
type StatusMod = typeof import("./status-window.ts");
let statusMod: StatusMod | null = null;

async function loadStatus(): Promise<StatusMod> {
  return (statusMod ??= await import("./status-window.ts"));
}

/** Open the YoreNet Status window (tray Status… / visual harness). */
export async function openNetworkStatus() {
  return (await loadStatus()).openStatusWindow();
}

// Two predicates, deliberately: the toggle needs "is it on screen?", the
// fail-toast gate needs "has the user asked for it?" — which is true from the
// click onward, INCLUDING the async mount. Collapsing them into one lets a
// dial that fails mid-mount toast an error the window is about to show
// anyway (caught in review on #844).
function statusIsVisible() {
  return !!statusMod?.isStatusVisible();
}
function statusIsRequested() {
  return !!statusMod?.isStatusRequested();
}

function trayClick() {
  // Toggle: if Status is open, close it; otherwise show it. Manual tray
  // click never auto-dials — Connect (in Status) / tray Connect… /
  // ensureOnline() from apps are the dial paths.
  if (statusIsVisible()) statusMod?.hideStatusWindow();
  else openNetworkStatus();
}

function trayContext(e: { clientX: number; clientY: number }) {
  const state = getState();
  const items: MenuItem[] = [];
  if (state === "online") {
    items.push({ label: "Disconnect", action: () => disconnect() });
  } else if (state === "connecting") {
    items.push({ label: "Cancel", action: () => cancelConnect() });
  } else {
    items.push({ label: "Connect…", action: () => ensureOnline().catch(() => {}) });
  }
  items.push({
    label: "Status…",
    action: () => openNetworkStatus(),
  });
  openContextMenu(e.clientX, e.clientY, items);
}

// ── Connect toast ───────────────────────────────────────────────────────
//
// An app-driven ensureOnline() must give feedback without stealing focus, so
// the dial narrates itself through a progress toast. The Status window (if
// the user has it open) renders the same signals independently.

type ConnectToast = ReturnType<typeof notifyProgress>;
let connectToast: ConnectToast | null = null;

function dismissConnectToast() {
  if (!connectToast) return;
  connectToast.dismiss();
  connectToast = null;
}

function beginConnectToast() {
  dismissConnectToast();
  connectToast = notifyProgress("Connecting…", {
    title: "YoreNet",
    actions: [{ label: "Cancel", onClick: () => cancelConnect() }],
  });
}

function onProgress({ text, frac }: NetworkProgress) {
  connectToast?.update(frac == null ? { text } : { text, value: Math.round(frac * 100), max: 100 });
}

function onStateChange(next: string) {
  updateTrayForState();
  if (next === "connecting") {
    beginConnectToast();
    return;
  }
  if (next === "online") {
    const toast = connectToast;
    connectToast = null;
    toast?.done("Connected!");
    return;
  }
  // offline — a clean hangup, a cancel, or a failed dial.
  dismissConnectToast();
  const err = getLastError();
  // Status already shows the error + a Retry button, so don't double up.
  if (err && !statusIsRequested()) {
    notify(err.message || err.code, {
      title: "YoreNet",
      timeout: 8000,
      actions: [{ label: "Retry", onClick: () => ensureOnline().catch(() => {}) }],
    });
  }
}

// ── Boot ────────────────────────────────────────────────────────────────

export function initNetwork() {
  addTray({
    id: TRAY_ID,
    label: LABEL_PER_STATE.offline,
    icon: GLYPH_PER_STATE.offline.icon,
    onClick: trayClick,
    onContextMenu: trayContext,
  });
  networkState.on((next: string) => onStateChange(next));
  peerStatsProp.on(() => updateTrayForState());
  busOn<NetworkProgress>(TOPIC_NETWORK_PROGRESS, onProgress);
  busOn(TOPIC_NETWORK_ACTIVITY, () => flashTrayActivity(TRAY_ID));
}
