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
  setStyleVars as setTrayStyleVars,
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

// ONE glyph for every YoreNet surface — the modem (the Status window and
// Settings ▸ YoreNet carry it too). State is carried by COLOR rather than by
// swapping the sprite, so the tray keeps a stable, recognizable YoreNet mark;
// it used to swap in a px-cellular-signal-* ramp by peer count, which read as
// three unrelated icons.
const TRAY_ICON = "px-modem";

// State → tint. Tokens only (never raw hex) so both themes track — .px-icon
// paints with `background-color: currentColor`, so setting `color` on the
// tray element tints the mask.
//   offline    : dim  — present but inert
//   connecting : warn — in progress
//   online     : accent at 0 peers (reachable, nobody around yet),
//                success once at least one peer is connected
const TRAY_COLOR = {
  offline: "rgb(var(--c-fg) / 0.45)",
  connecting: "rgb(var(--c-warn) / 0.95)",
  alone: "rgb(var(--c-accent) / 0.9)",
  peered: "rgb(var(--c-success) / 0.95)",
} as const;

const LABEL_PER_STATE: Record<string, string> = {
  offline: "YoreNet — offline",
  connecting: "YoreNet — connecting…",
};

function updateTrayForState() {
  const state = getState();
  let label, color;
  if (state === "online") {
    const { peerCount } = getPeerStats();
    color = peerCount > 0 ? TRAY_COLOR.peered : TRAY_COLOR.alone;
    label =
      peerCount === 0
        ? "YoreNet — online (no peers found yet)"
        : `YoreNet — online (${peerCount} peer${peerCount === 1 ? "" : "s"})`;
  } else {
    color = state === "connecting" ? TRAY_COLOR.connecting : TRAY_COLOR.offline;
    label = LABEL_PER_STATE[state] || LABEL_PER_STATE.offline;
  }
  // The peer count moved out of the glyph and into the tooltip + Status
  // window; the tint distinguishes connected-with-peers from alone.
  updateTray(TRAY_ID, { icon: TRAY_ICON, attention: false, label });
  setTrayStyleVars(TRAY_ID, { color });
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
    icon: TRAY_ICON,
    onClick: trayClick,
    onContextMenu: trayContext,
  });
  // The tint is a style var on the icon element, which only exists once the
  // tray has rendered it — set it through the same path every later state
  // change uses rather than leaving the first paint untinted.
  setTrayStyleVars(TRAY_ID, { color: TRAY_COLOR.offline });
  networkState.on((next: string) => onStateChange(next));
  peerStatsProp.on(() => updateTrayForState());
  busOn<NetworkProgress>(TOPIC_NETWORK_PROGRESS, onProgress);
  busOn(TOPIC_NETWORK_ACTIVITY, () => flashTrayActivity(TRAY_ID));
}
