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
// SCOPE: Start launcher + task-button window switcher + per-window task-button
// ICONS + a right-aligned ticking CLOCK (v1 cb-taskbar parity for those three).
// DEFERRED: a populated system tray (a stub slot is reserved between the strip
// and the clock until a v2 tray API exists), desktop icons, a dock, show-desktop
// / Quick-Launch affordances, and full v1 cb-taskbar pixel parity (this matches
// the general shape — bottom bar, accent-tinted, token-themed).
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
  type WindowEntry,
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
// The per-window glyph sits left of the label (v1 cb-task-button .cb-task-glyph:
// 14px, accent-tinted, 6px gap before the label).
const TASK_GLYPH_STYLE: StyleObject = {
  flex: "0 0 auto",
  marginRight: "6px",
  color: "rgb(var(--c-accent) / 0.95)",
};

// Reserved system-tray slot (between the task strip and the clock) — empty
// until a v2 tray API exists, so the bar already reads start | tasks | tray |
// clock like v1. No border/padding while empty so it's invisible (v1 cb-tray
// collapses the same way in its .is-empty state).
const TRAY_STYLE: StyleObject = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
};

// Right-aligned clock (v1 cb-clock): time + dimmer date, accent-bordered on its
// left edge, never shrinks.
const CLOCK_STYLE: StyleObject = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  gap: "8px",
  height: "24px",
  padding: "0 10px",
  boxSizing: "border-box",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  whiteSpace: "nowrap",
  userSelect: "none",
};
const CLOCK_TIME_STYLE: StyleObject = { whiteSpace: "nowrap", fontWeight: "500" };
const CLOCK_DATE_STYLE: StyleObject = { whiteSpace: "nowrap", color: "rgb(var(--c-fg) / 0.55)" };

// Resolve a task button's glyph the same way v1's glyphForWindow does, but from
// what a host-realm WindowEntry exposes:
//   1. The window's own `icon` (a per-window px-/icon-name override the Window
//      widget may carry — e.g. Filer shifting between computer/folder glyphs).
//      Read defensively: the WindowEntry `icon` field is being added by the
//      Window-widget half of this gap, so it may be absent in the meantime.
//   2. Otherwise the owning app's registry glyph, matched off the window's
//      title (the Window `title` prop, stored on the entry).
//   3. Otherwise a generic window glyph, so every task button still carries one.
function iconForWindow(entry: WindowEntry): string {
  const own = (entry as { icon?: unknown }).icon;
  if (typeof own === "string" && own) return own;
  const app = appForTitle(entry.title);
  return app?.icon || "window-frame";
}

// Normalize a title/label for matching: lowercase, alphanumerics only. So a
// window titled "Calc" matches the registry app "Calculator" (calc ⊂ calculator)
// and "Clock"/"Mines"/"Filer" match exactly, without the window having to carry
// the app id.
function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
function appForTitle(title: string | undefined): (typeof APPS)[number] | undefined {
  if (!title) return undefined;
  const t = norm(title);
  if (!t) return undefined;
  // Prefer an exact title/label match; fall back to a prefix relationship
  // (covers the "Calc" window ↔ "Calculator" app abbreviation).
  let prefixHit: (typeof APPS)[number] | undefined;
  for (const a of APPS) {
    const names = [norm(a.title), norm(a.label ?? "")].filter(Boolean);
    if (names.includes(t)) return a;
    if (!prefixHit && names.some((n) => n.startsWith(t) || t.startsWith(n))) prefixHit = a;
  }
  return prefixHit;
}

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

function taskButton(entry: WindowEntry, isActive: boolean): ElementSpec {
  const key = entry.instanceKey;
  const title = entry.title ?? "Window";
  const label = Text({
    style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: "0" },
    children: title,
  });
  const btn = Box({
    role: "button",
    style: { ...TASK_BTN_STYLE, ...(isActive ? TASK_BTN_ACTIVE : {}) },
    onClick: () => onTaskClick(key),
    children: [Icon({ name: iconForWindow(entry), size: 14, style: TASK_GLYPH_STYLE }), label],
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
    .map((w) => withActiveCss(globalCss, () => realize(taskButton(w, w.instanceKey === active))));
  strip.replaceChildren(...nodes);
}

// Format the clock the way v1 cb-clock does: a 24h-ish "h:mm" time over a short
// weekday/day/month date. (v1 uses toLocaleTimeString/DateString; we mirror the
// shape — time without seconds, dim date — without depending on the app realm's
// pinned-time facade, since the taskbar is host chrome and reads the wall clock.)
function clockStrings(d: Date): { time: string; date: string } {
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const date = d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return { time, date };
}

// Build the right-aligned clock and start it ticking once a second. Returns the
// spec; the live <span>s are found post-realize so setInterval can update their
// textContent (host realm — desktop-shell is NOT sandboxed, so real timers are
// allowed, unlike the per-app SES compartments which must use pc-os/time).
function buildClock(): ElementSpec {
  const timeEl = Text({ style: CLOCK_TIME_STYLE, children: "" });
  const dateEl = Text({ style: CLOCK_DATE_STYLE, children: "" });
  timeEl.attrs = { ...(timeEl.attrs ?? {}), "data-clock-time": "" };
  dateEl.attrs = { ...(dateEl.attrs ?? {}), "data-clock-date": "" };
  const clock = Box({ style: CLOCK_STYLE, children: [timeEl, dateEl] });
  clock.attrs = { ...(clock.attrs ?? {}), "data-clock": "" };
  return clock;
}

function startClock(clockEl: HTMLElement): void {
  const timeEl = clockEl.querySelector("[data-clock-time]");
  const dateEl = clockEl.querySelector("[data-clock-date]");
  const tick = (): void => {
    const { time, date } = clockStrings(new Date());
    if (timeEl) timeEl.textContent = time;
    if (dateEl) dateEl.textContent = date;
  };
  tick();
  setInterval(tick, 1000);
}

// Build + mount the taskbar. `launch` is the boot's launchApp. Layout mirrors
// v1: start | task-strip (flex) | tray (reserved/empty) | clock (right).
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

  // Reserved (empty) system-tray slot — see TRAY_STYLE. Renders nothing until a
  // v2 tray API lands; reserving the slot documents the deferred item and keeps
  // the start | tasks | tray | clock order stable.
  const tray = Box({ style: TRAY_STYLE });
  tray.attrs = { ...(tray.attrs ?? {}), "data-tray": "" };

  const clock = buildClock();

  const bar = Box({ style: TASKBAR_STYLE, children: [start, strip, tray, clock] });
  bar.attrs = { ...(bar.attrs ?? {}), "data-taskbar": "" };

  const node = withActiveCss(globalCss, () => realize(bar)) as HTMLElement;
  document.body.appendChild(node);

  // Drive the task strip off the window-manager's change notifications (fired on
  // window register/unregister/activate/minimize). Re-render once now for the
  // initial (empty) state.
  const stripEl = node.querySelector("[data-task-strip]") as HTMLElement;
  setChangeNotifier(() => renderStrip(stripEl));
  renderStrip(stripEl);

  // Start the clock ticking (host-realm setInterval).
  const clockEl = node.querySelector("[data-clock]") as HTMLElement;
  if (clockEl) startClock(clockEl);

  return node;
}
