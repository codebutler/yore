// Task buttons. One button per "open" yore-window — specifically: any
// registered window that is either solo (no group) or is its group's
// lead. Subscribes to TOPIC_WINDOWS_CHANGED and re-renders the strip
// on any add/remove/visibility/activation change.
//
// Click behavior (Windows convention):
//   visible + active  → minimize
//   visible + !active → bring to front (activate)
//   minimized         → restore (and activate)
//
// Minimize / restore go through window.minimizeWindow + dock.restoreWindow
// today (those still belong to dock.js until step 7 swaps them out for
// the WM lifecycle ops and the FLIP morph targets these buttons).

import { listWindows, bringToFront, TOPIC_WINDOWS_CHANGED } from "../window-manager/index.ts";
import { on as busOn } from "../bus.ts";
import { closeWindow, minimizeWindow, restoreWindow, toggleMaximize } from "../window-actions.ts";

import { APPS, appPath } from "../app-registry.ts";
import { glyphForApp, paintGlyph } from "../icon-glyph.ts";
import { isMobile } from "../mobile.ts";
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.ts";
import { hostsEnabled as canPreview } from "../html-canvas.ts";
import { attachPreview } from "./task-preview.ts";
import { isOnCurrentWorkspace } from "../virtual-desktops.ts";
import { wireDragReorder as installDragReorder } from "./drag-reorder.ts";
import { isWindowEl, type WindowEl } from "../window-manager/window-el.ts";
import { createTaskButton } from "./elements.ts";
import type { TaskButtonEl } from "./elements.ts";

// A task button element, with the leave-animation guard expando.
type TaskBtnEl = TaskButtonEl & { _leaving?: boolean };

// Structural view over the app registry for string indexing (APPS is a huge
// literal union — same pattern as glyphForApp in js/icon-glyph.ts).
const appsById = APPS as Record<string, { label?: string; icon?: string } | undefined>;

// Dynamic import: this module is statically imported by main.js (via
// js/taskbar/index.js — part of the pre-swControlled boot graph), so a
// static import of the .ts engine would break the first uncontrolled page
// load — see main.js's `swControlled` comment.
function openContextMenu(
  x: number,
  y: number,
  items: { label?: string; action?: () => unknown; disabled?: boolean; separator?: boolean }[],
) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

let stripEl: Element | null = null;

// User-defined order of task buttons by target id. Drag-reorder updates
// this; rebuild() sorts the live wins by it. In-memory only — task
// buttons disappear with their windows, so there's no point persisting.
const userOrder: string[] = [];
const REORDER_MIME = "application/x-yore-task-reorder";

function isLead(win: WindowEl) {
  // Tray-only windows (e.g. Egg) opt out of task buttons on desktop —
  // they minimize/restore to/from their tray icon instead. On mobile the
  // switcher is the only path to bring a hidden window back, so include
  // them anyway so utility dialogs and tray-backed apps stay reachable —
  // but only while they're actually visible. Once a utility minimizes
  // itself (e.g. Network's dial-up auto-hides after Connected), it's not
  // something the user is meant to dig back up from the switcher.
  if (win.hasAttribute("no-task-button")) {
    if (!isMobile()) return false;
    if (win.classList.contains("minimized")) return false;
  }
  // Closed windows lose their task button entirely (re-launch via
  // Start / desktop creates a fresh button).
  if (win.dataset.closed) return false;
  // Windows living on another virtual desktop don't show in this desktop's
  // taskbar.
  if (!isOnCurrentWorkspace(win)) return false;
  const group = win.getAttribute("group");
  return !group || win.hasAttribute("group-lead");
}

function titleFor(win: WindowEl) {
  // `task-label` overrides just the taskbar button (and mobile switcher),
  // leaving the titlebar text alone. Amp uses this to show the playing
  // track in the taskbar while the titlebar stays "Amp".
  return (
    win.getAttribute("task-label") ||
    win.getAttribute("label") ||
    win.getAttribute("name") ||
    "Window"
  );
}

// Glyph for a task button. Precedence:
//   1. `data-icon-img` — raster URL for a per-window full-color glyph
//      (Buzz sets it to the buddy's identicon SVG data URI so each
//      IM window's task button carries the buddy's avatar).
//   2. `icon` attribute — px-* class override (Filer uses this when
//      navigating between root/folders; apps with shifting identity
//      over their lifetime use the same hook).
//   3. App-registry launcher glyph for the owning app id.
function glyphForWindow(win: WindowEl) {
  if (win.dataset.iconImg) return { avatarImg: win.dataset.iconImg };
  return win.getAttribute("icon") || glyphForApp(win.getAttribute("app") ?? "");
}

function targetIdFor(win: WindowEl) {
  // Stable, opaque id for the FLIP morph to point at later. Freshly
  // minted UUID stashed on the element on first call; opaque on
  // purpose — never derived from title / app id / any user-visible
  // string, since multi-instance apps share titles and a collision
  // would mean two windows share a single taskbar button.
  let id = win.dataset.taskId;
  if (!id) {
    id = crypto.randomUUID();
    win.dataset.taskId = id;
  }
  return id;
}

function rebuild() {
  if (!stripEl) return;
  const strip = stripEl;
  if (isMobile()) return rebuildMobile();
  const rawWins = (listWindows() as WindowEl[]).filter(isLead);
  // Compute target ids up front. targetIdFor stashes a generated id on
  // the element, so subsequent calls are idempotent.
  const byId = new Map<string, WindowEl>();
  for (const win of rawWins) byId.set(targetIdFor(win), win);
  syncUserOrder(byId);
  // Drive iteration by userOrder so user-dragged order wins. New windows
  // were appended to userOrder by syncUserOrder, so they land at the end.
  const wins = userOrder.map((id) => byId.get(id)).filter((w): w is WindowEl => Boolean(w));
  const have = new Map<string | undefined, TaskBtnEl>();
  for (const btn of strip.querySelectorAll<TaskBtnEl>("yore-task-button")) {
    have.set(btn.dataset.target, btn);
  }
  const want = new Set<string>();
  for (const win of wins) want.add(targetIdFor(win));
  // Flag departures *before* the placement walk so the cursor below
  // recognizes them as fixed slots — otherwise survivors get inserted
  // before the soon-to-leave button and snap past it when its
  // `.leaving` class finally lands.
  for (const [id, btn] of have) {
    if ((id !== undefined && want.has(id)) || btn._leaving) continue;
    btn._leaving = true;
    btn.classList.add("leaving");
    setTimeout(() => btn.remove(), 200);
  }
  // Cursor walks the strip so we can place each live button in the right
  // spot without disturbing buttons that are currently animating out —
  // those keep their slot so the leave animation reads as collapsing the
  // gap, not as the survivors jumping past them.
  let cursor: (ChildNode & { _leaving?: boolean }) | null = strip.firstChild;
  for (const win of wins) {
    while (cursor && cursor._leaving) cursor = cursor.nextSibling;
    const id = targetIdFor(win);
    const label = titleFor(win);
    let btn = have.get(id);
    if (!btn) {
      const fresh: TaskBtnEl = createTaskButton();
      btn = fresh;
      btn.dataset.target = id;
      btn.setAttribute("label", label);
      // createTaskButton() no longer stamps its label from the `label`
      // attribute at connect time (there's no connectedCallback anymore) —
      // set the text explicitly via the same expando setLabel() every
      // update uses.
      btn.setLabel(label);
      // Rich hover preview replaces the text tooltip when html-in-canvas is
      // available; otherwise fall back to the plain data-tooltip.
      if (!canPreview()) btn.setAttribute("data-tooltip", label);
      // Enter animation: starts at zero width, transitions to natural
      // width on the next frame. CSS owns the actual transition.
      btn.classList.add("entering");
      strip.insertBefore(btn, cursor);
      btn.setIcon(glyphForWindow(win));
      requestAnimationFrame(() => fresh.classList.remove("entering"));
      btn.addEventListener("click", () => clickButton(win));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openButtonContextMenu(e.clientX, e.clientY, win);
      });
      wireDragReorder(btn);
      attachPreview(btn, () => win);
    } else {
      btn.setLabel?.(label);
      if (!canPreview()) btn.setAttribute("data-tooltip", label);
      btn.setIcon?.(glyphForWindow(win));
      if (cursor !== btn) strip.insertBefore(btn, cursor);
    }
    cursor = btn.nextSibling;
    // State classes mirror window state so CSS can style:
    //   .pressed   → window is visible+active
    //   .min       → window is minimized
    //   .attention → window has requested attention (pulse animation)
    const minimized = win.classList.contains("minimized");
    const active = win.classList.contains("active");
    btn.classList.toggle("pressed", !minimized && active);
    btn.classList.toggle("min", minimized);
    btn.classList.toggle("attention", win.hasAttribute("attention"));
  }
}

// Reconcile userOrder with the live set of lead windows: drop ids whose
// windows have closed, append ids for newly opened windows in their
// natural insertion order.
function syncUserOrder(byId: Map<string, WindowEl>) {
  for (let i = userOrder.length - 1; i >= 0; i--) {
    if (!byId.has(userOrder[i])) userOrder.splice(i, 1);
  }
  for (const id of byId.keys()) {
    if (!userOrder.includes(id)) userOrder.push(id);
  }
}

// HTML5 drag-to-reorder via the shared taskbar helper (js/taskbar/
// drag-reorder.js) — same vertical drop-indicator + half-of-target
// after-semantics used by the Quick Launch strip.
function wireDragReorder(btn: HTMLElement) {
  installDragReorder(btn, {
    strip: () => stripEl,
    mime: REORDER_MIME,
    itemSelector: "yore-task-button",
    getId: (el) => el.dataset.target ?? "",
    onReorder: reorderTask,
  });
}

function reorderTask(srcId: string, targetId: string, after: boolean) {
  const srcIdx = userOrder.indexOf(srcId);
  if (srcIdx < 0) return;
  userOrder.splice(srcIdx, 1);
  let targetIdx = userOrder.indexOf(targetId);
  if (targetIdx < 0) {
    // Target vanished between dragstart and drop — restore source and bail.
    userOrder.splice(srcIdx, 0, srcId);
    return;
  }
  if (after) targetIdx += 1;
  userOrder.splice(targetIdx, 0, srcId);
  rebuild();
}

function clickButton(win: WindowEl) {
  const minimized = win.classList.contains("minimized");
  const active = win.classList.contains("active");
  if (minimized) {
    restoreWindow(win);
  } else if (active) {
    minimizeWindow(win);
  } else {
    bringToFront(win);
  }
}

// Right-click on a task button — Restore / Minimize / Maximize / Pin /
// Close. Items disabled when the matching titlebar button is opted out
// or the action would be a no-op (e.g. Restore on an already-active,
// non-minimized, non-maximized window). Built as data and handed to the
// shared openContextMenu helper, which owns animation, keyboard nav,
// click-outside, and viewport clamping.
async function openButtonContextMenu(x: number, y: number, win: WindowEl) {
  const minimized = win.classList.contains("minimized");
  const maximized = win.classList.contains("maximized");
  const active = win.classList.contains("active");
  const canMin = !win.hasAttribute("no-minimize");
  const canMax = !win.hasAttribute("no-maximize");
  const canClose = !win.hasAttribute("no-close");

  // Pin/Unpin row — only when the window's owning app has a canonical
  // .app path under /Apps (shell apps like PC and visual kinds skip).
  const appId = win.getAttribute("app");
  const pinTarget = appId ? appPath(appId) : null;
  const pinned = pinTarget ? await isQlPinned(pinTarget) : false;

  /** @type {Array<{ label?: string, action?: () => unknown, disabled?: boolean, separator?: boolean }>} */
  const items: Array<{
    label?: string;
    action?: () => unknown;
    disabled?: boolean;
    separator?: boolean;
  }> = [
    {
      label: "Restore",
      action: () => {
        if (minimized) restoreWindow(win);
        else bringToFront(win);
      },
      disabled: active && !minimized && !maximized,
    },
    {
      label: "Minimize",
      action: () => minimizeWindow(win),
      disabled: !canMin || minimized,
    },
    {
      label: maximized ? "Unmaximize" : "Maximize",
      action: () => toggleMaximize(win),
      disabled: !canMax,
    },
  ];
  if (pinTarget) {
    items.push({ separator: true });
    items.push({
      label: pinned ? "Unpin from Taskbar" : "Pin to Taskbar",
      action: async () => {
        if (pinned) {
          const pinPath = await findPinByTarget(pinTarget);
          if (pinPath) unpinFromQuickLaunch(pinPath);
        } else if (appId) {
          const entry = appsById[appId];
          pinToQuickLaunch({
            name: entry?.label || appId,
            target: pinTarget,
            icon: entry?.icon || null,
          });
        }
      },
    });
  }
  items.push({ separator: true });
  items.push({ label: "Close", action: () => closeWindow(win), disabled: !canClose });

  openContextMenu(x, y, items);
}

// ── Mobile switcher ──────────────────────────────────────────────────
//
// On mobile the per-window task buttons collapse into one "switcher"
// button reflecting the active window. Tapping it drops a drawer down
// from the bar that lists every open lead window with a tap-to-activate
// row + per-row close. There's no per-window-button enter/leave
// animation here — the drawer rebuilds wholesale on every change.

let switcherBtn: TaskButtonEl | null = null;
let drawerEl: HTMLDivElement | null = null;
let drawerOpen = false;
let drawerOutsideHandler: ((e: PointerEvent) => void) | null = null;

function activeWindow(wins: WindowEl[]) {
  // Only return a window that's actually onscreen — when everything is
  // minimized (e.g. just after Show Desktop), the switcher should fall to
  // its empty state and hide, not paint the last visible window's label.
  return (
    wins.find((w) => w.classList.contains("active") && !w.classList.contains("minimized")) ||
    wins.find((w) => !w.classList.contains("minimized")) ||
    null
  );
}

// Track which window the inline X currently targets so its click handler
// closes that specific lead even after a presence change.
let switcherActiveWin: WindowEl | null = null;

function rebuildMobile() {
  const wins = (listWindows() as WindowEl[]).filter(isLead);
  ensureSwitcherButton();
  paintSwitcher(activeWindow(wins), wins.length);
  if (drawerOpen) renderDrawerRows(wins);
}

function ensureSwitcherButton() {
  if (switcherBtn && switcherBtn.isConnected) return;
  if (!stripEl) return;
  stripEl.replaceChildren();
  switcherBtn = createTaskButton();
  switcherBtn.classList.add("switcher");
  switcherBtn.addEventListener("click", toggleDrawer);
  stripEl.appendChild(switcherBtn);
  // Inline close-X for the currently-shown lead window. Sits at the
  // trailing edge of the switcher tab; tap closes that window without
  // opening the drawer. Hidden via CSS when the switcher is .empty.
  const close = document.createElement("button");
  close.className = "yore-switcher-close";
  close.type = "button";
  close.setAttribute("aria-label", "Close window");
  close.addEventListener("click", (e) => {
    e.stopPropagation();
    if (switcherActiveWin) closeWindow(switcherActiveWin);
  });
  switcherBtn.appendChild(close);
}

function paintSwitcher(win: WindowEl | null, totalWins: number) {
  if (!switcherBtn) return;
  switcherActiveWin = win || null;
  switcherBtn.classList.remove("empty", "all-min");
  if (win) {
    switcherBtn.setLabel?.(titleFor(win));
    switcherBtn.setIcon?.(glyphForWindow(win));
  } else if (totalWins > 0) {
    // Windows are open but all minimized (typical after Show Desktop) —
    // keep the switcher live so the user can pop the drawer and restore,
    // but drop to a generic label so we don't lie about which window is
    // active. Count surfaces how much state is hiding under the tap.
    switcherBtn.setLabel?.(totalWins === 1 ? "1 window" : totalWins + " windows");
    switcherBtn.setIcon?.(null);
    switcherBtn.classList.add("all-min");
  } else {
    switcherBtn.setLabel?.("—");
    switcherBtn.setIcon?.(null);
    switcherBtn.classList.add("empty");
  }
  switcherBtn.classList.toggle("pressed", drawerOpen);
}

function toggleDrawer() {
  if (drawerOpen) closeDrawer();
  else openDrawer();
}

function openDrawer() {
  if (drawerOpen) return;
  if (!drawerEl) {
    drawerEl = document.createElement("div");
    drawerEl.className = "yore-switcher-drawer";
    document.querySelector("yore-taskbar")?.appendChild(drawerEl);
  }
  drawerOpen = true;
  renderDrawerRows((listWindows() as WindowEl[]).filter(isLead));
  drawerEl.classList.add("open");
  switcherBtn?.classList.add("pressed");
  // Close on any outside tap. Capture phase so listeners inside the
  // drawer can stopPropagation if they need to.
  const outsideHandler = (e: PointerEvent) => {
    const target = e.target as Node | null;
    if (drawerEl?.contains(target)) return;
    if (switcherBtn?.contains(target)) return;
    closeDrawer();
  };
  drawerOutsideHandler = outsideHandler;
  setTimeout(() => document.addEventListener("pointerdown", outsideHandler, true), 0);
}

function closeDrawer() {
  if (!drawerOpen) return;
  drawerOpen = false;
  drawerEl?.classList.remove("open");
  switcherBtn?.classList.remove("pressed");
  if (drawerOutsideHandler) {
    document.removeEventListener("pointerdown", drawerOutsideHandler, true);
    drawerOutsideHandler = null;
  }
}

function renderDrawerRows(wins: WindowEl[]) {
  if (!drawerEl) return;
  // Closing the last window from inside the drawer should dismiss the
  // popup rather than leaving an "empty" panel hanging open.
  if (!wins.length && drawerOpen) {
    closeDrawer();
    return;
  }
  drawerEl.replaceChildren();
  // "Show desktop" action row — taskbar's button is hidden on mobile, so
  // we surface its toggle here. Routes through the real yore-show-desktop
  // element's click handler to reuse the snapshot/restore logic instead
  // of duplicating it.
  if (wins.length) {
    const sd = document.createElement("div");
    sd.className = "yore-switcher-row yore-switcher-row-action";
    const sdGlyph = document.createElement("span");
    sdGlyph.className = "yore-switcher-glyph px-icon px-grid-2x2";
    const sdLabel = document.createElement("span");
    sdLabel.className = "yore-switcher-label";
    sdLabel.textContent = "Show desktop";
    sd.appendChild(sdGlyph);
    sd.appendChild(sdLabel);
    sd.addEventListener("click", () => {
      document.querySelector<HTMLElement>("yore-show-desktop")?.click();
      closeDrawer();
    });
    drawerEl.appendChild(sd);
  }
  if (!wins.length) {
    const empty = document.createElement("div");
    empty.className = "yore-switcher-empty";
    empty.textContent = "No open windows";
    drawerEl.appendChild(empty);
    return;
  }
  for (const win of wins) {
    const row = document.createElement("div");
    row.className = "yore-switcher-row";
    const minimized = win.classList.contains("minimized");
    if (win.classList.contains("active") && !minimized) row.classList.add("active");
    if (minimized) row.classList.add("min");
    const glyph = document.createElement("span");
    glyph.className = "yore-switcher-glyph";
    paintGlyph(glyph, glyphForWindow(win));
    const label = document.createElement("span");
    label.className = "yore-switcher-label";
    label.textContent = titleFor(win);
    const close = document.createElement("button");
    close.className = "yore-switcher-close";
    close.type = "button";
    close.setAttribute("aria-label", "Close " + titleFor(win));
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      // Fade + collapse the row before closing the underlying window so
      // the drawer doesn't snap. The next TOPIC_WINDOWS_CHANGED rebuild
      // refreshes the drawer with the row already gone.
      row.classList.add("leaving");
      setTimeout(() => closeWindow(win), 180);
    });
    row.addEventListener("click", () => {
      if (win.classList.contains("minimized")) restoreWindow(win);
      else bringToFront(win);
      closeDrawer();
    });
    row.appendChild(glyph);
    row.appendChild(label);
    row.appendChild(close);
    drawerEl.appendChild(row);
  }
}

export function initTaskButtons() {
  stripEl = document.querySelector(".yore-tasks");
  if (!stripEl) return;
  busOn(TOPIC_WINDOWS_CHANGED, rebuild);
  // Live attribute changes (Filer setting `label` / `icon` per folder,
  // Notes retitling on rename, etc.) don't go through TOPIC_WINDOWS_CHANGED,
  // so observe label/icon attribute mutations across the tree and
  // resync the strip when they fire on any window element (`<yore-window>` or
  // a WindowSurface's `.yore-window` div — isWindowEl is tag-agnostic since
  // Phase 3b/3c).
  const obs = new MutationObserver((records) => {
    for (const r of records) {
      const t = r.target;
      if (isWindowEl(t)) {
        rebuild();
        return;
      }
    }
  });
  obs.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["label", "task-label", "icon", "data-icon-img", "attention"],
  });
  rebuild();
}
