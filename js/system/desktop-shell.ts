// The v2 desktop shell — host-realm system chrome that makes the built apps
// discoverable + usable. A bottom taskbar (v1 cb-taskbar layout) and a
// structured Start launcher (v1 cb-start-menu) that enumerates the app registry
// by category. Phase 0 booted straight into a single "hello" window with no way
// to reach or switch between apps.
//
// Host-realm (js/system/**, the DOM-allowed realm): the shell is NOT an app — it
// has no SES compartment. It builds inert pc-ui specs and realizes them directly
// (host renderer) under the GLOBAL emotion instance (it lives in document.body,
// outside any per-app shadow), appended to the body as persistent chrome. The
// task strip re-renders imperatively whenever the window-manager's set/activation
// changes (setChangeNotifier) — re-deriving from listWindows(), as the WM intends.
//
// TASKBAR layout mirrors v1 css/cb-taskbar.css exactly:
//   start (⌘ command glyph) | quick-launch | tasks (flex) | tray | clock | show-desktop
// The bar is 28px tall, accent-bordered, scanline-textured. The CLOCK reads the
// pinned-2003 wall clock (js/time.js, same source pc-os/time wraps) and formats
// "h:mm AM/PM" over "Mon D YYYY" — the v1 js/taskbar/clock.js format.
//
// START MENU mirrors v1 js/taskbar/start-menu.js + css/cb-start-menu.css: a
// Win2k-style vertical host-name sidebar down the left edge, then a list of
// CATEGORY rows (Desk / Games / Internet / Media / Studio / Tools — driven off
// the registry's `category` field, never a hard-coded app list) each opening a
// flyout submenu, a "PC" entry, and a system-action block (Settings, Run…, Lock,
// Log Off…). Built as a body-mounted floater (mountInBody) registered in the
// popup registry so Esc / click-outside dismiss it like every other menu.
//
// DEFERRED (noted, not faked): a live system tray API (the volume/network glyphs
// are rendered as the always-present v1 system entries, but click behavior +
// dynamic state are stubs); desktop icons; a dock; Quick-Launch pin persistence
// (the strip shows the v1 default pins). Run… / Lock / Log Off… have no v2 host
// implementation yet, so their rows are present (parity) but inert.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { BoxController, ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize, mountInBody } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { registerPopup, closePopup } from "/js/system/popup-registry.ts";
import { APPS, type AppEntry } from "/js/system/app-registry.ts";
import { now } from "/js/time.js";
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
import { installKeyboardBroker, pushHandler, type KeyEvent } from "/js/lib/pc-os/keyboard.ts";
import { wireMenuKeyboardNav, snapshotNavStates, type NavItem, type MenuKeyboardNavOpts } from "/js/lib/pc-ui-dom/menu-keyboard-nav.ts";

// v1 cb-taskbar height (css/cb-taskbar.css: `height: 28px`). Was 30 in the slice.
export const TASKBAR_H = 28;

const SCANLINE = (alpha: number): string =>
  `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / ${alpha}) 1px, rgb(var(--c-accent) / ${alpha}) 2px)`;

const TASKBAR_STYLE: StyleObject = {
  position: "fixed",
  left: "0",
  right: "0",
  bottom: "0",
  height: `${TASKBAR_H}px`,
  zIndex: "5000", // above windows, below menus (mountInBody floats at 100000)
  boxSizing: "border-box",
  display: "flex",
  alignItems: "stretch",
  background: "var(--bg-window)",
  borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.85)",
  backgroundImage: SCANLINE(0.05),
};

// v1 cb-start-button: glyph-only command symbol, 28px horizontal padding, a
// lightened bg lifted off bg-window, accent right border. NO "START" text.
// Dark mode bumps chroma so the lifted bg reads as saturated navy rather than
// gray (bg-window's chroma is near zero in dark mode). Mirrors the
// @media(prefers-color-scheme:dark) override in v1 css/cb-taskbar.css.
const START_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  padding: "0 28px",
  cursor: "var(--cursor-pointer)",
  background:
    "oklch(from var(--bg-window) calc(l + 0.12) c h)",
  "@media (prefers-color-scheme: dark)": {
    background:
      "oklch(from var(--bg-window) calc(l + 0.12) calc(c + 0.06) h)",
  },
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
};

// v1 .cb-quick-launch — pinned-app glyph row between the start button and the
// tasks. Glyph-only icons (no label), 18px boxes like tray icons.
const QUICK_LAUNCH_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "4px",
  padding: "0 6px",
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
};
const QL_ICON_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "18px",
  height: "18px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
};

// v1 .cb-tasks — only this strip flexes/shrinks under width pressure.
const STRIP_STYLE: StyleObject = {
  display: "flex",
  alignItems: "stretch",
  flex: "1 1 auto",
  minWidth: "0",
  gap: "2px",
  padding: "2px",
  overflow: "hidden",
};

// v1 cb-task-button: transparent bg, accent border, subtler scanline.
// Enter/leave animation (v1 css/cb-taskbar.css:128-145): max-width/min-width/
// opacity/padding/border-width/margin-right all transition 180ms ease-out.
// data-state="entering"|"leaving" collapses to width 0 + opacity 0 (mirrors
// the v1 `.entering,.leaving` class set by the taskbar JS on add/remove).
const TASK_BTN_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "1 1 auto",
  minWidth: "0",
  maxWidth: "160px",
  padding: "0 8px",
  cursor: "var(--cursor-pointer)",
  border: "1px solid rgb(var(--c-accent) / 0.35)",
  background: "transparent",
  color: "rgb(var(--c-fg) / 0.85)",
  overflow: "hidden",
  backgroundImage: SCANLINE(0.04),
  // Enter/leave slide — v1 180ms ease-out on all collapsing props.
  transition: [
    "max-width 180ms ease-out",
    "min-width 180ms ease-out",
    "opacity 180ms ease-out",
    "padding-left 180ms ease-out",
    "padding-right 180ms ease-out",
    "border-width 180ms ease-out",
    "margin-right 180ms ease-out",
  ].join(", "),
  '&[data-state="entering"], &[data-state="leaving"]': {
    maxWidth: "0",
    minWidth: "0",
    opacity: 0,
    paddingLeft: "0",
    paddingRight: "0",
    borderWidth: "0",
  },
};
// v1 cb-task-button.pressed — the active window's button.
const TASK_BTN_ACTIVE: StyleObject = {
  backgroundColor: "rgb(var(--c-accent) / 0.18)",
  borderColor: "rgb(var(--c-accent) / 0.6)",
};
// v1 .cb-task-glyph: 14px, accent-tinted, 6px gap before the label.
const TASK_GLYPH_STYLE: StyleObject = {
  flex: "0 0 auto",
  marginRight: "6px",
  color: "rgb(var(--c-accent) / 0.95)",
};
const TASK_LABEL_STYLE: StyleObject = {
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  flex: "1 1 auto",
  minWidth: "0",
  textTransform: "uppercase",
};

// v1 cb-tray — system-icon strip, accent left border, 18px glyph boxes.
const TRAY_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "4px",
  padding: "0 8px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
};
const TRAY_ICON_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "18px",
  height: "18px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.85)",
  overflow: "hidden",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
};

// v1 cb-clock — time + dimmer date, no left border (the tray carries it), never
// shrinks. (v1 cb-clock has no border itself; the tray's left border is the
// separator and the clock sits right of it.)
const CLOCK_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "6px",
  padding: "0 8px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  whiteSpace: "nowrap",
  userSelect: "none",
};
const CLOCK_TIME_STYLE: StyleObject = { whiteSpace: "nowrap" };
const CLOCK_DATE_STYLE: StyleObject = { whiteSpace: "nowrap", color: "rgb(var(--c-fg) / 0.55)" };

// v1 cb-show-desktop — far-right grid glyph, accent left border.
const SHOW_DESKTOP_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 auto",
  padding: "0 8px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
};

// ── Quick Launch + tray defaults (v1 system-defaults.js seed) ────────────────
// v1's default Quick Launch pins: Surf (globe), Text (file-text), Calc
// (calculator). Surf isn't built in v2, so its glyph renders for visual parity
// but launches nothing yet; Text/Calc launch their real apps.
const QUICK_LAUNCH: { icon: string; appId: string | null; tooltip: string }[] = [
  { icon: "px-globe", appId: null, tooltip: "Surf" },
  { icon: "px-file-text", appId: "text", tooltip: "Text" },
  { icon: "px-calculator", appId: "calc", tooltip: "Calc" },
];
// v1's always-present system tray entries (js/taskbar/volume.js + network/index
// .js register these at boot): volume + network. Click behavior is deferred
// until a v2 tray/audio/network API exists.
const TRAY_ICONS: { icon: string; tooltip: string }[] = [
  { icon: "px-volume-3", tooltip: "Volume" },
  { icon: "px-modem", tooltip: "Network" },
];

// ── Task buttons (window switcher) ───────────────────────────────────────────

// Resolve a task button's glyph the same way v1's glyphForWindow does, but from
// what a host-realm WindowEntry exposes:
//   1. The window's own `icon` (a per-window override the Window widget carries).
//   2. Otherwise the owning app's registry glyph, matched off the title.
//   3. Otherwise a generic window glyph, so every task button still carries one.
function iconForWindow(entry: WindowEntry): string {
  // WindowEntry.icon is already typed string | undefined — read it directly.
  if (entry.icon) return entry.icon;
  const app = appForTitle(entry.title);
  return app?.icon || "window-frame";
}

// Normalize a title/label for matching: lowercase, alphanumerics only. So a
// window titled "Calc" matches the registry app "Calculator" (calc ⊂ calculator)
// and "Clock"/"Mines"/"Filer" match exactly, without the window carrying the id.
function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
function appForTitle(title: string | undefined): AppEntry | undefined {
  if (!title) return undefined;
  const t = norm(title);
  if (!t) return undefined;
  let prefixHit: AppEntry | undefined;
  for (const a of APPS) {
    const names = [norm(a.title), norm(a.label ?? "")].filter(Boolean);
    if (names.includes(t)) return a;
    if (!prefixHit && names.some((n) => n.startsWith(t) || t.startsWith(n))) prefixHit = a;
  }
  return prefixHit;
}

// A task-button click toggles the window: minimized → restore + focus; the
// active window → minimize; a background window → focus.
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
  const btn = Box({
    role: "button",
    style: { ...TASK_BTN_STYLE, ...(isActive ? TASK_BTN_ACTIVE : {}) },
    onClick: () => onTaskClick(key),
    children: [
      Icon({ name: iconForWindow(entry), size: 14, style: TASK_GLYPH_STYLE }),
      Text({ style: TASK_LABEL_STYLE, children: title }),
    ],
    "data-task-button": key,
    ...(isActive ? { "data-active": "" } : {}),
  });
  return btn;
}

// Animate task strip changes — diff against the current DOM to find added/removed
// buttons, then stamp data-state="entering"/"leaving" and let the CSS transition
// fire (v1 js/taskbar/task-buttons.js `entering`/`leaving` class pattern).
// ENTER: stamp data-state=entering (collapses to width 0) → rAF flip to nothing
//   (transition drives to full width).
// LEAVE: stamp data-state=leaving (collapses to width 0) → setTimeout remove.
// Buttons that survive the diff keep their DOM node + update the active style.
const TASK_BTN_LEAVE_MS = 190; // 180ms transition + 10ms slack

function renderStrip(strip: HTMLElement): void {
  const active = activeWindow()?.instanceKey ?? null;
  const current = listWindows().filter((w) => w.taskbarEligible);

  // Index existing DOM nodes by their data-task-button key.
  const existing = new Map<string, HTMLElement>();
  for (const child of Array.from(strip.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const key = child.dataset["taskButton"];
    if (key) existing.set(key, child);
  }

  const nextKeys = new Set(current.map((w) => w.instanceKey));

  // Remove buttons no longer in the list: stamp leaving, delay removal.
  for (const [key, el] of existing) {
    if (!nextKeys.has(key)) {
      existing.delete(key);
      el.setAttribute("data-state", "leaving");
      setTimeout(() => {
        if (el.parentNode === strip) strip.removeChild(el);
      }, TASK_BTN_LEAVE_MS);
    }
  }

  // Add + reorder: walk the desired list and reconcile against the strip's live
  // children (post-leave nodes are still present but being removed). We rebuild
  // in order, inserting new buttons at the right position.
  let insertBefore: ChildNode | null = null; // null = append at end
  // Collect the "staying" nodes in their desired order for reconciliation.
  const orderedExisting: HTMLElement[] = [];
  for (const w of current) {
    const el = existing.get(w.instanceKey);
    if (el) orderedExisting.push(el);
  }

  for (const w of current) {
    const isActive = w.instanceKey === active;
    const existing_node = existing.get(w.instanceKey);
    if (existing_node) {
      // Update active style directly — avoid re-realize for active-state changes.
      if (isActive) {
        existing_node.style.backgroundColor = "rgb(var(--c-accent) / 0.18)";
        existing_node.style.borderColor = "rgb(var(--c-accent) / 0.6)";
        existing_node.dataset["active"] = "";
      } else {
        existing_node.style.backgroundColor = "";
        existing_node.style.borderColor = "";
        delete existing_node.dataset["active"];
      }
      // Move if out of order (simple reorder: remove + re-insert).
      // Find the next non-leaving node after the current insertion cursor.
      if (insertBefore !== null && existing_node !== insertBefore) {
        strip.insertBefore(existing_node, insertBefore);
      } else if (insertBefore === null && existing_node.nextSibling !== null) {
        // Node is not last — re-append.
        const hasLeavingAfter = (): boolean => {
          let sib = existing_node.nextSibling;
          while (sib) {
            if (sib instanceof HTMLElement && sib.getAttribute("data-state") !== "leaving") return false;
            sib = sib.nextSibling;
          }
          return true;
        };
        if (!hasLeavingAfter()) strip.appendChild(existing_node);
      }
    } else {
      // New button — realize, stamp entering, insert, then rAF-flip to open.
      const realized = withActiveCss(globalCss, () => realize(taskButton(w, isActive)));
      if (!(realized instanceof HTMLElement)) throw new Error("taskButton did not produce an HTMLElement");
      const newEl: HTMLElement = realized;
      newEl.setAttribute("data-state", "entering");
      if (insertBefore !== null) {
        strip.insertBefore(newEl, insertBefore);
      } else {
        strip.appendChild(newEl);
      }
      requestAnimationFrame(() => {
        if (newEl.parentNode === strip) newEl.removeAttribute("data-state");
      });
    }
    // Advance insertion cursor: next sibling of the node we just placed.
    const placed = existing.get(w.instanceKey) ?? strip.lastElementChild;
    insertBefore = placed ? placed.nextSibling : null;
  }
}

// ── Clock ────────────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// v1 js/taskbar/clock.js format: "h:mm AM/PM" + "Mon D YYYY" (12-hour, no
// leading zero on the hour, no weekday). `d` comes from now() (js/time.js),
// whose YEAR is pinned to 2003 — so the date reads "Jun 1 2003", not the host's
// real year (that raw ISO-ish toLocale… string was the 23% taskbar diff).
function fmtTime(d: Date): string {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  const mm = m < 10 ? "0" + m : "" + m;
  return `${h}:${mm} ${ampm}`;
}
function fmtDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
}

function buildClock(): ElementSpec {
  return Box({
    style: CLOCK_STYLE,
    children: [
      Text({ style: CLOCK_TIME_STYLE, children: "", "data-clock-time": "" }),
      Text({ style: CLOCK_DATE_STYLE, children: "", "data-clock-date": "" }),
    ],
    "data-clock": "",
  });
}

function startClock(clockEl: HTMLElement): void {
  const timeEl = clockEl.querySelector("[data-clock-time]");
  const dateEl = clockEl.querySelector("[data-clock-date]");
  const tick = (): void => {
    const d = new Date(now()); // host-realm, pinned-year wall clock (number → Date)
    if (timeEl) timeEl.textContent = fmtTime(d);
    if (dateEl) dateEl.textContent = fmtDate(d);
  };
  tick();
  setInterval(tick, 1000);
}

// ── Start menu — structured launcher (v1 cb-start-menu parity) ───────────────

// v1's /Apps category folders, in the v1 listing order (alphabetical), with the
// folder glyphs from the VFS mount table (js/vfs/index.js). The Start menu shows
// a row per category that has at least one registered app; clicking it opens a
// flyout submenu of that category's apps. Driven off the registry `category`
// field — never a hard-coded per-app list.
const CATEGORIES: { id: string; label: string; icon: string }[] = [
  { id: "desk", label: "Desk", icon: "px-file-text" },
  { id: "game", label: "Games", icon: "px-gamepad" },
  { id: "internet", label: "Internet", icon: "px-cloud" },
  { id: "media", label: "Media", icon: "px-media" },
  { id: "studio", label: "Studio", icon: "px-image" },
  { id: "tool", label: "Tools", icon: "px-toolcase" },
];
// v1 category folder names map a couple of registry-category aliases ("game" →
// "Games", "tool" → "Tools"); these match CATEGORY_PATHS in js/app-registry.js.

// Start menu slide-up animation (v1 css/cb-start-menu.css:22-30):
//   transform: translateY(100%) → translateY(0) on open; reverse on close.
//   180ms ease-out. data-state="open"|"closing" mirrors .open/.closing.
const STARTMENU_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "row",
  minWidth: "224px",
  maxWidth: "304px",
  maxHeight: "70vh",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  transform: "translateY(100%)",
  transition: "transform 180ms ease-out",
  '&[data-state="open"]': { transform: "translateY(0)" },
  '&[data-state="closing"]': { transform: "translateY(100%)" },
};
// v1 .cb-start-sidebar — vertical brand strip; the host name reads bottom-to-top.
const SIDEBAR_STYLE: StyleObject = {
  flex: "0 0 24px",
  alignSelf: "stretch",
  background: "var(--bg-window)",
  borderRight: "1px solid rgb(var(--c-accent) / 0.35)",
  position: "relative",
  overflow: "hidden",
};
const SIDEBAR_TEXT_STYLE: StyleObject = {
  position: "absolute",
  left: "50%",
  bottom: "12px",
  transformOrigin: "left bottom",
  transform: "translateX(0.6em) rotate(-90deg)",
  whiteSpace: "nowrap",
  fontFamily: '"VT323", monospace',
  fontSize: "18px",
  letterSpacing: "0.18em",
  color: "rgb(var(--c-accent) / 0.9)",
};
const LIST_STYLE: StyleObject = {
  flex: "1 1 auto",
  minWidth: "0",
  display: "flex",
  flexDirection: "column",
  overflowY: "auto",
  backgroundImage: SCANLINE(0.03),
};
// Submenu slide-in from left (v1 css/cb-start-menu.css:164-167):
//   translateX(-8px)+opacity:0 → translateX(0)+opacity:1 on open; reverse .closing.
//   120ms ease-out. data-state="open"|"closing" mirrors .open/.closing.
const SUBMENU_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  minWidth: "180px",
  maxWidth: "240px",
  maxHeight: "70vh",
  overflowY: "auto",
  background: "var(--bg-window)",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  backgroundImage: SCANLINE(0.03),
  transformOrigin: "left top",
  transform: "translateX(-8px)",
  opacity: 0,
  transition: "transform 120ms ease-out, opacity 120ms ease-out",
  '&[data-state="open"]': { transform: "translateX(0)", opacity: 1 },
  '&[data-state="closing"]': { transform: "translateX(-6px)", opacity: 0 },
};
const ITEM_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  padding: "4px 12px",
  cursor: "var(--cursor-pointer)",
  lineHeight: "16px",
  color: "rgb(var(--c-fg) / 0.85)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
};
const ITEM_LABEL_STYLE: StyleObject = {
  flex: "1 1 auto",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  color: "rgb(var(--c-fg) / 0.85)",
};
const ITEM_ARROW_STYLE: StyleObject = {
  flex: "0 0 auto",
  color: "rgb(var(--c-fg) / 0.55)",
  fontSize: "11px",
};
const SEPARATOR_STYLE: StyleObject = {
  height: "1px",
  background: "rgb(var(--c-accent) / 0.35)",
};
const EMPTY_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.5,
  fontStyle: "italic",
};

// v1 parity: an empty-category folder row renders dimmed, non-interactive.
// No submenu arrow (nothing to open), no hover bg — same icon + label as a
// normal folder row so the menu height/structure exactly matches v1 even when
// no apps are registered in that category.
const DISABLED_FOLDER_STYLE: StyleObject = {
  ...ITEM_STYLE,
  cursor: "var(--cursor-default)",
  opacity: 0.4,
  "&:hover": {}, // suppress hover highlight
};

// All registered apps in a given listing-category (registry `category` field).
// Sorted by display label. `widget-gallery` (no category — a v2-only parity
// tool, not a v1 app) is excluded so it never surfaces in the launcher.
function appsInCategory(catId: string): AppEntry[] {
  return APPS.filter((a) => a.category === catId).sort((x, y) =>
    (x.label ?? x.title).localeCompare(y.label ?? y.title),
  );
}

// A start-menu leaf row: glyph + label, click → action.
// data-start-nav-item carries the label so the keyboard helper can discover
// this row and use its text for typeahead matching.
function leafRow(icon: string | undefined, label: string, onClick: () => void): ElementSpec {
  const kids: ElementSpec[] = [];
  if (icon) kids.push(Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }));
  kids.push(Text({ style: ITEM_LABEL_STYLE, children: label }));
  return Box({ role: "menuitem", style: ITEM_STYLE, onClick, children: kids, "data-start-nav-item": label });
}

// A disabled start-menu folder row for a category that has no registered apps.
// Shows the icon + label (same structure as an active folder row) but without a
// submenu arrow, pointer cursor, or hover highlight — purely for v1 height/
// structure parity (all 6 categories are always visible; empty ones are dimmed).
function disabledFolderRow(icon: string, label: string): ElementSpec {
  return Box({
    role: "menuitem",
    "aria-disabled": "true",
    style: DISABLED_FOLDER_STYLE,
    children: [
      Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }),
      Text({ style: { ...ITEM_LABEL_STYLE, flex: "1 1 auto" }, children: label }),
    ],
    "data-start-folder-disabled": label,
  });
}

// A start-menu folder row: glyph + label + right chevron. Hovering or clicking
// opens its flyout submenu to the right; the controller (openSub) closes any
// sibling flyout first, so only one is ever open (v1's top-level + one flyout).
//
// Event handlers receive a sanitized SynthEvent (no `currentTarget`) because the
// renderer projects events through the SES membrane even for host-realm code.
// We capture the BoxController via `controllerRef` so the handler can call
// getBoundingClientRect() for submenu placement — no raw HTMLElement needed.
// A stable closure token (`rowToken`) lets openSub skip re-opening the same row.
function folderRow(
  icon: string,
  label: string,
  openSub: (token: object, getRect: () => DOMRect) => void,
): ElementSpec {
  const rowToken = {}; // stable per-row identity — compared by reference
  let ctrl: BoxController | null = null;
  const trigger = (): void => {
    if (ctrl) openSub(rowToken, () => ctrl?.getBoundingClientRect() ?? new DOMRect());
  };
  return Box({
    role: "menuitem",
    style: ITEM_STYLE,
    controllerRef: (c) => { ctrl = c; },
    onPointerEnter: trigger,
    onClick: trigger,
    children: [
      Icon({ name: icon, size: 16, style: { flex: "0 0 auto" } }),
      Text({ style: ITEM_LABEL_STYLE, children: label }),
      Text({ style: ITEM_ARROW_STYLE, children: "▸" }), // ▸ right-pointing triangle
    ],
    "data-start-folder": label,
    // data-start-nav-item marks this row for the keyboard-nav helper discovery.
    "data-start-nav-item": label,
  });
}

// Highlight applied directly to Start-menu item elements (emotion-inline-styled,
// no `[data-state]` CSS selector). Mirrors ITEM_STYLE's hover/active palette.
const startMenuHighlight: MenuKeyboardNavOpts["onHighlightChange"] = (el, highlighted) => {
  if (highlighted) {
    el.style.background = "rgb(var(--c-accent) / 0.32)";
    el.style.outline = "1px solid rgb(var(--c-accent) / 0.7)";
    el.style.outlineOffset = "-1px";
  } else {
    el.style.background = "";
    el.style.outline = "";
    el.style.outlineOffset = "";
  }
};

let startSeq = 0;

// Descriptor for a single keyboard-navigable Start-menu row, built in
// declaration order alongside the spec rows. Married to a realized HTMLElement
// after mountInBody to form a NavItem.
interface StartNavDef {
  label: string;
  activate: () => void;
  /** Provided for folder rows (ArrowRight opens the flyout). */
  expand?: () => void;
}

// Open the structured Start launcher above the start button. Returns a handle.
// `launch(id)` is the boot's launchApp. The menu floats via mountInBody (which
// stamps [data-pcui-float]); its outer wrapper carries role="menu" (the shell
// parity harness screenshots the [data-pcui-float] [role=menu] element, and the
// whole menu — sidebar included — must be inside it). Registered as a "menu"
// popup so Esc / click-outside / focus-loss dismiss it via popup-registry.
// Keyboard nav (ArrowUp/Down/Home/End/Enter/Space/Escape/Tab/ArrowRight/Left/
// typeahead) is wired via menu-keyboard-nav.ts + pc-os/keyboard.pushHandler.
function openStartMenu(
  launch: (id: string) => void,
  hostName: string,
  startButtonEl: HTMLElement | null,
): { close: () => void } {
  const id = `startmenu-${++startSeq}`;
  // One flyout submenu open at a time (v1 keeps the top level + one flyout).
  let openSubHandle: { el: HTMLElement; contentEl: HTMLElement; dispose: () => void } | null = null;
  let openSubFor: object | null = null;
  let unregisterSubKb: (() => void) | null = null;
  // Unregisters the flyout's own popup-registry entry (registered in openSub,
  // removed in closeSub). Separate from unregisterSubKb (the keyboard handler).
  let unregisterSubPopup: (() => void) | null = null;
  const subId = `${id}-sub`;

  const close = (): void => closePopup(id);
  const launchAndClose = (appId: string): void => {
    close();
    launch(appId);
  };

  const closeSub = (): void => {
    if (unregisterSubKb) {
      unregisterSubKb();
      unregisterSubKb = null;
    }
    if (unregisterSubPopup) {
      unregisterSubPopup();
      unregisterSubPopup = null;
    }
    if (openSubHandle) {
      // Slide-out close animation (v1 .closing: translateX(-6px)+opacity:0; 120ms).
      // data-state goes on contentEl (the styled Box); handle.el is the wrapper.
      const handle = openSubHandle;
      openSubHandle = null;
      openSubFor = null;
      handle.contentEl.setAttribute("data-state", "closing");
      setTimeout(() => { handle.dispose(); }, 130); // 120ms + 10ms slack
    }
  };

  // Build + place a flyout submenu of the category's apps to the right of the
  // hovered/clicked row. Re-opening the same row (identified by `token`) is a
  // no-op; a different row swaps the flyout. `getRect` calls the row's
  // BoxController.getBoundingClientRect() for placement (no raw HTMLElement).
  // When opened via keyboard (token = the shared folder-row token, getRect from
  // the BoxController), keyboard nav is also wired on the flyout so ArrowLeft
  // collapses it back to the parent.
  const openSub = (catId: string, token: object, getRect: () => DOMRect): void => {
    if (openSubFor === token) return;
    closeSub();
    openSubFor = token;
    const apps = appsInCategory(catId);
    // Build spec rows and a parallel NavDef list for keyboard nav.
    const subNavDefs: StartNavDef[] = [];
    const rows: ElementSpec[] =
      apps.length === 0
        ? [Box({ style: EMPTY_STYLE, children: [Text({ children: "(empty)" })] })]
        : apps.map((a) => {
            const appLabel = a.label ?? a.title;
            subNavDefs.push({ label: appLabel, activate: () => launchAndClose(a.id) });
            return leafRow(a.icon, appLabel, () => launchAndClose(a.id));
          });
    const sub = Box({ role: "menu", style: SUBMENU_STYLE, children: rows, "data-start-submenu": catId });
    openSubHandle = mountInBody(sub);
    // Position to the right of the row, clamped into the viewport.
    const rRect = getRect();
    const sRect = openSubHandle.el.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    let left = rRect.right;
    if (left + sRect.width > vw - 8) left = Math.max(8, rRect.left - sRect.width);
    let top = rRect.top;
    if (top + sRect.height > vh - 8) top = Math.max(8, vh - 8 - sRect.height);
    openSubHandle.el.style.left = `${left}px`;
    openSubHandle.el.style.top = `${top}px`;
    // Slide-in open animation (v1 css/cb-start-menu.css:164-167):
    //   translateX(-8px)+opacity:0 → translateX(0)+opacity:1 in 120ms ease-out.
    // data-state goes on contentEl (the styled Box); wrapper el is for placement.
    const capturedSub = openSubHandle;
    requestAnimationFrame(() => { capturedSub.contentEl.setAttribute("data-state", "open"); });

    // Wire keyboard nav on the flyout submenu. ArrowLeft / Escape close just
    // this flyout and resume the parent's keyboard handler (the parent's
    // pushHandler is still in the broker stack below this one).
    if (subNavDefs.length > 0 && openSubHandle) {
      const subEl = openSubHandle.el;
      const subNavEls = Array.from(subEl.querySelectorAll<HTMLElement>("[data-start-nav-item]"));
      const subNavItems: NavItem[] = subNavDefs.slice(0, subNavEls.length).map((def, i) => ({
        el: subNavEls[i],
        label: def.label,
        activate: () => {
          def.activate();
        },
      }));
      snapshotNavStates(subNavItems);
      unregisterSubKb = wireMenuKeyboardNav(subNavItems, {
        onClose: closeSub,
        // ArrowLeft on the submenu closes just the flyout (parent resumes).
        onLeft: closeSub,
        handlerName: `start-sub-kb:${id}`,
        onHighlightChange: startMenuHighlight,
      });
    }
    // Register the open flyout in the popup stack as a closeOnEsc:true child of
    // the root. When the flyout is open, closeTopmost() finds it first (most
    // recently registered) and calls closeSub() — collapsing the flyout only.
    // A second Escape then reaches the root and closes the whole launcher.
    // This replaces the prior static subId registration (closeOnEsc:false / no-op
    // close), which left the root as the only Esc target and so collapsed the
    // whole menu on the first Escape press (v1 closes flyout-first, root-second).
    const capturedSubHandle = openSubHandle;
    unregisterSubPopup = registerPopup({
      id: subId,
      kind: "menu",
      ownerWindow: null,
      parent: id,
      closeOnFocusLoss: false,
      closeOnClickOutside: false,
      closeOnEsc: true,
      close: closeSub,
      el: () => capturedSubHandle?.el ?? null,
    });
  };

  // Sidebar (vertical host-name banner).
  const sidebar = Box({
    style: SIDEBAR_STYLE,
    children: [Text({ style: SIDEBAR_TEXT_STYLE, children: hostName })],
  });

  // List rows: all 6 category folders (v1 always shows all — empty ones are
  // dimmed/disabled), separator, PC, separator, Settings + Run…, separator,
  // Lock + Log Off… (v1 start-menu.js bottom block).
  // navDefs is built in parallel — one entry per [data-start-nav-item] row.
  const rows: ElementSpec[] = [];
  const navDefs: StartNavDef[] = [];

  for (const cat of CATEGORIES) {
    const hasApps = appsInCategory(cat.id).length > 0;
    if (hasApps) {
      // Folder row: trigger is shared between pointer-enter/click AND ArrowRight.
      const trigger = (): void => {
        // For keyboard-triggered expand we need a getRect — the BoxController
        // is captured inside folderRow via controllerRef. We can't access it
        // here, so folderRow's own trigger handles pointer/click. For keyboard
        // ArrowRight we call the same openSub with a getRect that reads the
        // nav item's element (available after mount) — resolved via closure
        // after mount (see buildRootNav below).
        //
        // folderRow already installs onPointerEnter + onClick pointing to the
        // same openSub call; the expand fn below is only for keyboard ArrowRight.
      };
      void trigger; // suppress "unused" — documented above
      rows.push(folderRow(cat.icon, cat.label, (token, getRect) => openSub(cat.id, token, getRect)));
      navDefs.push({
        label: cat.label,
        // activate = open the submenu (same as click). Returns false to keep
        // parent open while flyout appears — v1 Enter on a folder row opens
        // the flyout and keeps the menu open.
        activate: () => {
          // Expand will be wired after mount — see buildRootNav below.
        },
        // expand placeholder — filled after mount with the real openSub call.
        expand: undefined,
      });
    } else {
      rows.push(disabledFolderRow(cat.icon, cat.label));
      // Disabled rows have no data-start-nav-item, so no navDef entry.
    }
  }
  // PC — opens the Filer/PC app (registry shell entry). launchAndClose dismisses
  // the whole launcher (which closes the flyout too via the registry cascade).
  const pc = APPS.find((a) => a.id === "filer");
  rows.push(Box({ style: SEPARATOR_STYLE }));
  navDefs.push({ label: pc?.label ?? "PC", activate: () => launchAndClose("filer") });
  rows.push(leafRow(pc?.icon ?? "px-computer", pc?.label ?? "PC", () => launchAndClose("filer")));
  rows.push(Box({ style: SEPARATOR_STYLE }));
  // Settings / Run… / Lock / Log Off… — the v1 system-action block. None have a
  // v2 host implementation yet, so the rows are present (parity) but their only
  // action is to dismiss the launcher (like any v1 menu item click does); their
  // real behaviors land when the host facades (settings/run/lock/session) exist.
  navDefs.push({ label: "Settings", activate: close });
  rows.push(leafRow("px-settings-cog", "Settings", close));
  navDefs.push({ label: "Run…", activate: close });
  rows.push(leafRow("px-terminal", "Run…", close));
  rows.push(Box({ style: SEPARATOR_STYLE }));
  navDefs.push({ label: "Lock", activate: close });
  rows.push(leafRow("px-lock", "Lock", close));
  navDefs.push({ label: "Log Off…", activate: close });
  rows.push(leafRow("px-logout", "Log Off…", close));

  const list = Box({ style: LIST_STYLE, children: rows, "data-start-list": "" });
  // Closing the flyout when the cursor enters a NON-folder row: attach a single
  // pointerenter on the list that closes the sub unless the target is a folder
  // row (v1's triangle-safe behavior is simplified to "leave a folder → keep;
  // enter a leaf → close").
  const menu = Box({ role: "menu", style: STARTMENU_STYLE, children: [sidebar, list], "data-start-menu": "" });

  const handle = mountInBody(menu);
  // Close the flyout when a non-folder row is hovered (delegated).
  handle.el.addEventListener("pointerover", (e) => {
    // target may be any EventTarget (text nodes, SVG nodes, etc.); only
    // HTMLElements support .closest(), so guard before calling it.
    if (e.target instanceof HTMLElement && !e.target.closest("[data-start-folder]")) closeSub();
  });

  // Build the root nav items now that the DOM exists. Each [data-start-nav-item]
  // in the root list (NOT the submenu — that's mounted separately) corresponds
  // 1:1 with a navDef entry. Folder rows also get their expand fn wired here
  // (they need the realized element's getBoundingClientRect for placement).
  const buildRootNav = (): NavItem[] => {
    const listEl = handle.el.querySelector("[data-start-list]");
    if (!listEl) return [];
    const navEls = Array.from(listEl.querySelectorAll<HTMLElement>(":scope > [data-start-nav-item]"));
    const navItems: NavItem[] = [];
    let defIdx = 0;
    for (const el of navEls) {
      const def = navDefs[defIdx++];
      if (!def) break;
      const isFolderEl = el.dataset["startFolder"] !== undefined;
      const catLabel = el.dataset["startFolder"];
      const catDef = isFolderEl ? CATEGORIES.find((c) => c.label === catLabel) : undefined;
      const item: NavItem = {
        el,
        label: def.label,
        activate: () => {
          if (isFolderEl && catDef) {
            // Folder activation via keyboard (Enter/Space): open the flyout and
            // return false so the parent menu stays open (v1 parity — the
            // Start menu doesn't close when a folder row is Enter-pressed).
            openSub(catDef.id, {} /* fresh token = always opens */, () => el.getBoundingClientRect());
            return false;
          }
          def.activate();
          return undefined;
        },
        expand: isFolderEl && catDef
          ? (): void => {
              openSub(catDef.id, {} /* fresh token */, () => el.getBoundingClientRect());
            }
          : undefined,
      };
      navItems.push(item);
    }
    return navItems;
  };

  const rootNavItems = buildRootNav();
  snapshotNavStates(rootNavItems);
  const unregisterRootKb = wireMenuKeyboardNav(rootNavItems, {
    onClose: close,
    // ArrowLeft on the root menu is not consumed (no parent).
    onLeft: null,
    handlerName: `start-kb:${id}`,
    onHighlightChange: startMenuHighlight,
  });

  // Anchor: bottom-left of the menu sits at the taskbar's top-left, so the menu
  // grows UPWARD above the bar (v1 opens above the start button).
  const rect = handle.el.getBoundingClientRect();
  const vh = window.innerHeight || 768;
  handle.el.style.left = "0px";
  handle.el.style.top = `${Math.max(0, vh - TASKBAR_H - rect.height)}px`;

  // Slide-up open animation: menu mounts at translateY(100%) (behind taskbar);
  // flip data-state to "open" on the next frame so the transition fires (v1
  // cb-start-menu transform 180ms ease-out). data-state goes on contentEl (the
  // styled Box where the &[data-state] emotion selectors are registered).
  requestAnimationFrame(() => { handle.contentEl.setAttribute("data-state", "open"); });

  // Animated close: set data-state=closing (reverse 180ms), then dispose.
  const CLOSE_MS = 190; // 180ms + 10ms slack
  const animatedStartClose = (): void => {
    handle.contentEl.setAttribute("data-state", "closing");
    setTimeout(() => {
      unregisterRootKb();
      closeSub();
      handle.dispose();
    }, CLOSE_MS);
  };

  registerPopup({
    id,
    kind: "menu",
    ownerWindow: null,
    parent: null,
    closeOnFocusLoss: true,
    closeOnClickOutside: true,
    closeOnEsc: true,
    close: () => {
      animatedStartClose();
    },
    el: () => handle.el,
  });
  // Register the start button as a child popup so a click on it counts as
  // "inside the start-menu subtree" (popup-registry subtreeContains walks the
  // chain) and doesn't dismiss the launcher. The start button's own onClick is
  // the sole toggle (closes it). The flyout entry is registered dynamically in
  // openSub (closeOnEsc:true so first Escape collapses only the flyout) and
  // unregistered in closeSub — no static subId entry here.
  registerPopup({
    id: `${id}-btn`,
    kind: "menu",
    ownerWindow: null,
    parent: id,
    closeOnFocusLoss: false,
    closeOnClickOutside: false,
    closeOnEsc: false,
    close: () => {},
    el: () => startButtonEl,
  });

  return { close };
}

// ── Mount ─────────────────────────────────────────────────────────────────────

// Quick Launch glyph (no label); click launches the app (no-op for not-yet-built
// targets like Surf).
function quickLaunchIcon(spec: { icon: string; appId: string | null }, launch: (id: string) => void): ElementSpec {
  // Capture the non-null appId in the closure so the onClick handler has type
  // string (not string | null) without a cast.
  const { appId } = spec;
  return Box({
    role: "button",
    style: QL_ICON_STYLE,
    onClick: appId ? () => launch(appId) : undefined,
    children: [Icon({ name: spec.icon, size: 16 })],
    "data-quick-launch": appId ?? spec.icon,
  });
}

// System tray glyph (deferred behavior — see TRAY_ICONS).
function trayIcon(spec: { icon: string }): ElementSpec {
  return Box({ style: TRAY_ICON_STYLE, children: [Icon({ name: spec.icon, size: 16 })], "data-tray-icon": spec.icon });
}

// Build + mount the taskbar + wire the Start launcher. `launch` is the boot's
// launchApp. Layout mirrors v1 css/cb-taskbar.css exactly:
//   start | quick-launch | tasks (flex) | tray | clock | show-desktop
export function mountDesktopShell(launch: (id: string) => void): HTMLElement {
  // v1's host name is a random per-identity string (e.g. THE-DEN-LAPTOP). v2 has
  // no host-realm identity facade yet, so use the v1 ref value for the sidebar
  // banner — it's not pixel-matchable anyway (random in v1).
  const hostName = "THE-DEN-LAPTOP";

  // The start button toggles the launcher. openStartMenu registers the button as
  // a popup-containment child, so clicking it is NOT a dismissing "outside" click
  // — the menu stays up and this onClick is the sole toggle. Esc / a real
  // outside-click dismiss via the registry, disposing the floater; we detect
  // that by checking whether the [data-start-menu] floater is still in the DOM
  // (cheaper + race-free vs. tracking a handle the registry may already have
  // closed).
  // querySelector returns Element | null; the start button is always an HTMLElement
  // when the taskbar is in the DOM (mounted just above this call), so a null result
  // would be a programming error — but we still guard rather than assert.
  const getStartEl = (): HTMLElement | null => {
    const el = document.querySelector("[data-start-button]");
    return el instanceof HTMLElement ? el : null;
  };
  let startHandle: { close: () => void } | null = null;
  const start = Box({
    role: "button",
    style: START_STYLE,
    onClick: () => {
      if (startHandle && document.querySelector("[data-start-menu]")) {
        startHandle.close();
        startHandle = null;
        return;
      }
      startHandle = openStartMenu(launch, hostName, getStartEl());
    },
    children: [Icon({ name: "command", size: 16 })],
    "data-start-button": "",
  });

  const quickLaunch = Box({
    style: QUICK_LAUNCH_STYLE,
    children: QUICK_LAUNCH.map((q) => quickLaunchIcon(q, launch)),
    "data-quick-launch-strip": "",
  });

  const strip = Box({ style: STRIP_STYLE, "data-task-strip": "" });

  const tray = Box({ style: TRAY_STYLE, children: TRAY_ICONS.map((t) => trayIcon(t)), "data-tray": "" });

  const clock = buildClock();

  const showDesktop = Box({
    role: "button",
    style: SHOW_DESKTOP_STYLE,
    children: [Icon({ name: "grid-2x2", size: 16 })],
    "data-show-desktop": "",
  });

  const bar = Box({
    style: TASKBAR_STYLE,
    children: [start, quickLaunch, strip, tray, clock, showDesktop],
    "data-taskbar": "",
  });

  // realize(Box(...)) always produces an HTMLDivElement; guard with instanceof
  // so the return type narrows correctly rather than staying as Node.
  const realized = withActiveCss(globalCss, () => realize(bar));
  if (!(realized instanceof HTMLElement)) throw new Error("realize(bar) did not produce an HTMLElement");
  const node = realized;
  document.body.appendChild(node);

  // Drive the task strip off the window-manager's change notifications.
  // querySelector returns Element | null; the data-task-strip div is always
  // present (it was just realized above), so a missing result is a build error.
  const stripRaw = node.querySelector("[data-task-strip]");
  if (!(stripRaw instanceof HTMLElement)) throw new Error("data-task-strip not found in realized taskbar");
  const stripEl = stripRaw;
  setChangeNotifier(() => renderStrip(stripEl));
  renderStrip(stripEl);

  // Start the clock ticking (host-realm setInterval).
  const clockRaw = node.querySelector("[data-clock]");
  if (clockRaw instanceof HTMLElement) startClock(clockRaw);

  // ── Keyboard broker: install once, then wire Start-menu shortcuts ────────────
  // The broker needs a live getter for the active window key so it can dispatch
  // keydown to the active app's handler before the global stack. We pass
  // activeWindow() from the window-manager (host-realm; never crosses into SES).
  installKeyboardBroker(() => activeWindow()?.instanceKey ?? null);

  // toggleStart: open the Start menu (or close it if already open), the same
  // logic as the start-button onClick above. Extracted here so both Meta-tap and
  // Ctrl+Esc share the same code path.
  const toggleStart = (): void => {
    if (startHandle && document.querySelector("[data-start-menu]")) {
      startHandle.close();
      startHandle = null;
      return;
    }
    startHandle = openStartMenu(launch, hostName, getStartEl());
  };

  // Meta / Win key tap → Start menu (v1 TOPIC_META_TAP / meta-tracker.js).
  // We implement the same chord detection as v1's meta-tracker.js inline here:
  //   - Track Meta keydown timestamp; any non-Meta key between down and up cancels.
  //   - Defer ~80ms on keyup (same as v1's DEFER_MS) to catch a late blur from
  //     Cmd+Tab on macOS (the blur arrives ~10ms after the Cmd keyup).
  //   - Hold longer than 500ms (MAX_HOLD_MS) → not a tap.
  //   - Requires no modifier except Meta (no Alt/Ctrl/Shift chord).
  //   - Skips the tap when focus is in a text input.
  // We use a direct window.addEventListener on the CAPTURE phase, registered
  // BEFORE the broker's document listener (by importing this module first in
  // boot), so we see every key even if an app handler later consumes it — exactly
  // the same load-order trick v1's meta-tracker.js uses and explains.
  let metaDownAt = 0;
  let lastNonMetaAt = 0;
  let metaBlurAt = 0;
  const META_MAX_HOLD_MS = 500;
  const META_DEFER_MS = 80;

  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.key === "Meta") {
        if (metaDownAt === 0) metaDownAt = performance.now();
        return;
      }
      lastNonMetaAt = performance.now();
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e: KeyboardEvent) => {
      if (e.key !== "Meta") {
        lastNonMetaAt = performance.now();
        return;
      }
      const downAt = metaDownAt;
      metaDownAt = 0;
      if (downAt === 0) return;
      const upAt = performance.now();
      if (upAt - downAt > META_MAX_HOLD_MS) return;
      if (lastNonMetaAt > downAt) return;
      if (metaBlurAt > downAt) return;
      if (e.altKey || e.ctrlKey || e.shiftKey) return;
      // Don't toggle Start if focus is in a text field.
      const t = document.activeElement;
      if (t instanceof HTMLElement) {
        const tag = t.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable) return;
      }
      // Defer briefly to catch a late blur from Cmd+Tab on macOS.
      setTimeout(() => {
        if (metaBlurAt >= upAt - 5) return;
        if (lastNonMetaAt >= upAt - 5) return;
        toggleStart();
      }, META_DEFER_MS);
    },
    true,
  );
  window.addEventListener("blur", () => {
    metaBlurAt = performance.now();
  });

  // Ctrl+Esc → Start (v1 parity — an explicit chord, not a tap detection).
  // Registered via the broker so it participates in the priority stack (an open
  // modal's handler can return true to prevent this from firing, for example).
  // Ctrl+Esc → toggle Start menu. The handler receives an inert KeyEvent (the
  // broker projects the raw event before calling any handler — SES contract).
  // We explicitly check !altKey/!shiftKey/!metaKey to avoid shadowing real
  // chords. The popup-registry's plain-Escape handler excludes ctrlKey, so
  // this is the sole owner of Ctrl+Esc: toggleStart() checks the DOM to decide
  // open vs. close, and the broker returns true to consume the event.
  pushHandler("desktop:ctrl+esc", (e: KeyEvent) => {
    if (e.key === "Escape" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      toggleStart();
      return true;
    }
    return false;
  });

  return node;
}
