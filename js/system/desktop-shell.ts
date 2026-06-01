// The v2 desktop shell — host-realm system chrome that makes the built apps
// discoverable + usable. A bottom taskbar with (left) a Start button whose menu
// launches the app registry, and (right of it) a task-button strip: one button
// per open window, click to focus / minimize / restore. Phase 0 booted straight
// into a single "hello" window with no way to reach or switch between apps.
//
// Host-realm (js/system/**, the DOM-allowed realm): the shell is NOT an app — it
// has no SES compartment. It builds inert pc-ui specs and realizes them directly
// (host renderer) under the GLOBAL emotion instance (it lives in document.body,
// outside any per-app shadow), appended to the body as persistent chrome. The
// task strip re-renders imperatively whenever the window-manager's set/activation
// changes (setChangeNotifier) — re-deriving from listWindows(), as the WM intends.
//
// SCOPE: Start launcher + task-button window switcher. DEFERRED: a system tray +
// clock, desktop icons, a dock, per-window task-button icons (the entry carries
// only the title today), and v1 cb-taskbar pixel parity (this matches the general
// shape — bottom bar, accent-tinted, token-themed).
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import { APPS } from "/js/system/app-registry.ts";
import {
  listWindows,
  getWindow,
  activeWindow,
  activate,
  minimizeWindow,
  restoreWindow,
  setChangeNotifier,
} from "/js/system/window-manager/index.ts";

export const TASKBAR_H = 30;

const TASKBAR_STYLE: StyleObject = {
  position: "fixed",
  left: "0",
  right: "0",
  bottom: "0",
  height: `${TASKBAR_H}px`,
  zIndex: "5000", // above windows, below menus (openMenuAt floats at 100000)
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: "4px",
  padding: "0 4px",
  background: "var(--bg-window)",
  borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
  boxShadow: "0 -1px 0 rgb(var(--c-fg) / 0.08)",
};

const START_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  flex: "0 0 auto",
  height: "24px",
  padding: "0 10px",
  boxSizing: "border-box",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-pointer)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.22)" },
};

// The strip that holds the per-window task buttons — fills the bar to the right
// of Start, clipping when there are more buttons than fit.
const STRIP_STYLE: StyleObject = {
  flex: "1 1 auto",
  minWidth: "0",
  display: "flex",
  alignItems: "center",
  gap: "4px",
  overflow: "hidden",
};

const TASK_BTN_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 1 auto",
  minWidth: "0",
  maxWidth: "160px",
  height: "24px",
  padding: "0 10px",
  boxSizing: "border-box",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-pointer)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
};
// Pressed look for the active window's button (v1 cb-task-button[data-active]).
const TASK_BTN_ACTIVE: StyleObject = {
  background: "rgb(var(--c-accent) / 0.22)",
  borderColor: "rgb(var(--c-accent) / 0.6)",
};

// Open the app launcher anchored at the taskbar's top-left. openMenuAt anchors
// point-wise with "bottom-start" + flips near a viewport edge, so a point at the
// taskbar top renders the menu growing UPWARD above the bar.
function openStartMenu(launch: (id: string) => void): void {
  const items = APPS.map((a) => ({ label: a.label ?? a.title, icon: a.icon, onClick: () => launch(a.id) }));
  const vh = window.innerHeight || 768;
  openMenuAt({ x: 4, y: vh - TASKBAR_H - 2, items, kind: "menu", ownerWindow: null });
}

// A task-button click toggles the window: minimized → restore + focus; the active
// window → minimize; a background window → focus. After any of these the WM fires
// its change notifier, so the strip re-renders with the new active state.
function onTaskClick(key: string): void {
  const e = getWindow(key);
  if (!e) return;
  if (e.minimized) restoreWindow(key);
  else if (activeWindow()?.instanceKey === key) minimizeWindow(key);
  else activate(key);
}

function taskButton(title: string, key: string, isActive: boolean): ElementSpec {
  const btn = Box({
    role: "button",
    style: { ...TASK_BTN_STYLE, ...(isActive ? TASK_BTN_ACTIVE : {}) },
    onClick: () => onTaskClick(key),
    children: Text({
      style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: "0" },
      children: title,
    }),
  });
  btn.attrs = { ...(btn.attrs ?? {}), "data-task-button": key, ...(isActive ? { "data-active": "" } : {}) };
  return btn;
}

// Re-derive the task strip from the live window set. Imperative (host chrome):
// realize the current buttons under the global emotion scope and swap them in.
function renderStrip(strip: HTMLElement): void {
  const active = activeWindow()?.instanceKey ?? null;
  const nodes = listWindows()
    .filter((w) => w.taskbarEligible)
    .map((w) => withActiveCss(globalCss, () => realize(taskButton(w.title ?? "Window", w.instanceKey, w.instanceKey === active))));
  strip.replaceChildren(...nodes);
}

// Build + mount the taskbar. `launch` is the boot's launchApp.
export function mountDesktopShell(launch: (id: string) => void): HTMLElement {
  const start = Box({
    role: "button",
    style: START_STYLE,
    onClick: () => openStartMenu(launch),
    children: [Icon({ name: "menu", size: 16 }), Text({ children: "Start" })],
  });
  start.attrs = { ...(start.attrs ?? {}), "data-start-button": "" };

  const strip = Box({ style: STRIP_STYLE });
  strip.attrs = { ...(strip.attrs ?? {}), "data-task-strip": "" };

  const bar = Box({ style: TASKBAR_STYLE, children: [start, strip] });
  bar.attrs = { ...(bar.attrs ?? {}), "data-taskbar": "" };

  const node = withActiveCss(globalCss, () => realize(bar)) as HTMLElement;
  document.body.appendChild(node);

  // Drive the task strip off the window-manager's change notifications (fired on
  // window register/unregister/activate/minimize). Re-render once now for the
  // initial (empty) state.
  const stripEl = node.querySelector("[data-task-strip]") as HTMLElement;
  setChangeNotifier(() => renderStrip(stripEl));
  renderStrip(stripEl);

  return node;
}
