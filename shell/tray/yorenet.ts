import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// YoreNet's always-on chrome: the tray icon (state glyph, click/context menu)
// and the toasts that narrate a dial (progress while connecting, a Retry toast
// when one fails). Split out of the fabric in issue #843 — this file knows
// about widgets and never about Trystero; sdk/system/yorenet.ts is the reverse.
//
// It subscribes to the fabric's bus signals (networkState, peerStats,
// TOPIC_NETWORK_PROGRESS, TOPIC_NETWORK_ACTIVITY) and drives the fabric only
// through its public API (ensureOnline / disconnect / cancelConnect).
//
// The Status window is loaded LAZILY (first time the user opens it), so the
// initial tray module evaluation never pulls the Status-window toolkit in.

import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  flashActivity as flashTrayActivity,
  onClick as onTrayClick,
  onContextMenu as onTrayContextMenu,
} from "../../sdk/system/tray.ts";
import { notify, notifyProgress } from "../../sdk/system/notify.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import type * as StatusWindowModule from "./yorenet-status.ts";
import {
  Menu,
  accentColor,
  foregroundColor,
  successColor,
  warningColor,
} from "../../sdk/gui/toolkit.ts";
import {
  ensureOnline,
  getAutoConnect,
  disconnect,
  cancelConnect,
  getState,
  getLastError,
  getRelayCount,
  networkState,
  peerStats,
  TOPIC_NETWORK_ACTIVITY,
  TOPIC_NETWORK_PROGRESS,
  type NetworkProgress,
} from "../../sdk/system/yorenet.ts";

function openContextMenu(x: number, y: number, menu: Menu) {
  const environment = desktopEnvironment();
  environment.retirement.own(
    import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, menu, environment)),
  );
}

// ── Tray icon ───────────────────────────────────────────────────────────

const TRAY_ID = "network";

// ONE glyph for every YoreNet surface — the modem (the Status window and
// Settings ▸ YoreNet carry it too). State is carried by COLOR rather than by
// swapping the sprite, so the tray keeps a stable, recognizable YoreNet mark;
// it used to swap in a px-cellular-signal-* ramp by peer count, which read as
// three unrelated icons.
const TRAY_ICON = "px-modem";

// State → tint. Semantic colors (never raw CSS) keep both themes in sync.
//   offline    : dim  — present but inert
//   connecting : warn — in progress, or online with no relay that answers
//   online     : accent at 0 peers (reachable, nobody around yet),
//                success once at least one peer is connected
const TRAY_COLOR = {
  offline: foregroundColor(0.45),
  connecting: warningColor(0.95),
  alone: accentColor(0.9),
  peered: successColor(0.95),
} as const;

const LABEL_PER_STATE: Record<string, string> = {
  offline: "YoreNet — offline",
  connecting: "YoreNet — connecting…",
};

function updateTrayForState() {
  const state = getState();
  let label, color;
  if (state === "online" && !getRelayCount()) {
    color = TRAY_COLOR.connecting;
    label = "YoreNet — reconnecting (no relay answers)";
  } else if (state === "online") {
    const { peerCount } = peerStats.get();
    color = peerCount > 0 ? TRAY_COLOR.peered : TRAY_COLOR.alone;
    label =
      peerCount === 0
        ? "YoreNet — online (no peers found yet)"
        : `YoreNet — online (${String(peerCount)} peer${peerCount === 1 ? "" : "s"})`;
  } else {
    color = state === "connecting" ? TRAY_COLOR.connecting : TRAY_COLOR.offline;
    label = LABEL_PER_STATE[state] || LABEL_PER_STATE.offline;
  }
  // The peer count moved out of the glyph and into the tooltip + Status
  // window; the tint distinguishes connected-with-peers from alone.
  updateTray(TRAY_ID, { icon: TRAY_ICON, attention: false, label, color });
}

// ── Status window (lazy) ────────────────────────────────────────────────
//
// Held only once the user has actually opened Status. Until then the module
// is never fetched, and "is Status open?" is trivially false — which is all
// the fail-toast gate below needs.
type StatusMod = typeof StatusWindowModule;
let statusMod: StatusMod | null = null;

async function loadStatus(): Promise<StatusMod> {
  return (statusMod ??= await import("./yorenet-status.ts"));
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
  else desktopEnvironment().retirement.own(openNetworkStatus());
}

function trayContext(e: { x: number; y: number }) {
  const state = getState();
  const menu = new Menu();
  if (state === "online") {
    menu.add(new Menu("Disconnect").onClick(() => disconnect()));
  } else if (state === "connecting") {
    menu.add(
      new Menu("Cancel").onClick(() => {
        cancelConnect();
      }),
    );
  } else {
    menu.add(new Menu("Connect…").onClick(() => ensureOnline().catch(() => {})));
  }
  menu.add(new Menu("Status…").onClick(() => openNetworkStatus()));
  openContextMenu(e.x, e.y, menu);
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
  connectToast = notifyProgress("Connecting…", { title: "YoreNet", actions: ["Cancel"] }, () => {
    cancelConnect();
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
    notify(err.message || err.code, { title: "YoreNet", timeout: 8000, actions: ["Retry"] }, () => {
      ensureOnline().catch(() => {});
    });
  }
}

// ── Boot ────────────────────────────────────────────────────────────────

import { registerNetworkStatusOpener } from "../../sdk/system/yorenet/status.ts";

export function initNetwork() {
  registerNetworkStatusOpener(() => openNetworkStatus().then(() => undefined));
  addTray({
    id: TRAY_ID,
    label: LABEL_PER_STATE.offline,
    icon: TRAY_ICON,
  });
  onTrayClick(TRAY_ID, trayClick);
  onTrayContextMenu(TRAY_ID, trayContext);
  updateTray(TRAY_ID, { color: TRAY_COLOR.offline });
  const stops = [
    networkState.on((next: string) => {
      onStateChange(next);
    }),
    peerStats.on(() => {
      updateTrayForState();
    }),
    busOn<NetworkProgress>(TOPIC_NETWORK_PROGRESS, onProgress),
    busOn(TOPIC_NETWORK_ACTIVITY, () => {
      flashTrayActivity(TRAY_ID);
    }),
  ];
  if (getAutoConnect()) {
    ensureOnline().catch(() => {
      /* Connection failures are reported by the tray's state subscriber. */
    });
  }
  let active = true;
  return async () => {
    if (!active) return;
    active = false;
    const leaving = disconnect();
    const failures: unknown[] = [];
    for (const stop of [
      ...stops.reverse(),
      dismissConnectToast,
      () => {
        removeTray(TRAY_ID);
      },
    ]) {
      try {
        stop();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await leaving;
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, "Network tray disposal failed");
  };
}
