// Mount the bottom taskbar. Stamps the structural children inside
// <yore-taskbar>, registers a bottom strut so the WM keeps windows out of
// the taskbar's pixels, and wires up the start-button click, task
// buttons, tray flush, and clock tick.

import { isMobile } from "../mobile.ts";
import { initEdge, getEdge, applyEdge, edgeForPoint } from "./edge.ts";
import { flushPending as flushTray } from "./tray.ts";
import { initClock } from "./clock.ts";
import { initVolume } from "./volume.ts";
import { initTaskButtons } from "./task-buttons.ts";
import { initStartMenu } from "./start-menu.ts";
import { initShowDesktop } from "./show-desktop.ts";
import { initTaskbarContextMenu } from "./context-menu.ts";
import { initQuickLaunch } from "./quick-launch.ts";
import { createStartButton, createTray, createClock, createShowDesktop } from "./elements.ts";

export function initTaskbar() {
  // Dynamically imported (never a static top-level import of this .js file)
  // because sdk/gui/taskbar.ts is a `.ts` module: a static top-level import
  // would pull it into this module's eagerly-loaded graph — js/taskbar/
  // index.js is statically imported at the very top of main.js, BEFORE the
  // service worker is guaranteed to control the page (see main.js's
  // `swControlled` comment; js/app-mount.js's doMountWindow has the identical
  // dodge for sdk/gui/window-surface.ts). A dynamic import here only
  // resolves once initTaskbar() actually RUNS — main.js calls it from
  // startSession(), which is gated on `await swControlled` — so it's still
  // effectively "as early as possible": the very first statement of the
  // very first function that builds the bar's children, well before any
  // other taskbar/quick-launch DOM exists to flash unstyled.
  import("../../sdk/gui/taskbar.ts").then(({ adoptTaskbarStyles }) => adoptTaskbarStyles());

  const bar = document.querySelector<HTMLElement>("yore-taskbar");
  if (!bar) return;

  // Stamp child layout. Manual rather than a template so the slots stay
  // in a known order and CSS can target by tag selectors.
  while (bar.firstChild) bar.removeChild(bar.firstChild);
  const start = createStartButton();
  // Quick Launch strip — Win98-style pinned-app launchers between the
  // start button and the task buttons. quick-launch.js owns the icons.
  const quickLaunch = document.createElement("div");
  quickLaunch.className = "yore-quick-launch";
  const tasks = document.createElement("div");
  tasks.className = "yore-tasks";
  const tray = createTray();
  // Mobile-only chevron: hides the tray strip behind a button that
  // pops the icons out under the bar. Always present in the DOM so we
  // don't have to fork the bar's layout — CSS flips visibility based on
  // html.mobile.
  const trayToggle = document.createElement("div");
  trayToggle.className = "yore-tray-toggle";
  trayToggle.setAttribute("role", "button");
  trayToggle.setAttribute("aria-label", "System tray");
  const clock = createClock();
  // Virtual-desktop buzz — its own group between the clock and Show Desktop,
  // with a divider on each side. virtual-desktops.js fills + wires it.
  const buzz = document.createElement("div");
  buzz.className = "yore-desktop-buzz";
  const showDesktop = createShowDesktop();
  bar.appendChild(start);
  bar.appendChild(quickLaunch);
  bar.appendChild(tasks);
  bar.appendChild(trayToggle);
  bar.appendChild(tray);
  bar.appendChild(clock);
  bar.appendChild(buzz);
  bar.appendChild(showDesktop);

  // Tray-toggle behavior: open/close the tray popover on mobile only.
  // Click anywhere else closes it. Popover is anchored under the chevron
  // (we compute the right offset live since clock/showDesktop widths
  // depend on locale + content).
  let trayOpenHandler: ((ev: PointerEvent) => void) | null = null;
  trayToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = tray.classList.toggle("mobile-open");
    trayToggle.classList.toggle("open", open);
    if (open) {
      // Anchor the popover's right edge to the chevron's right edge so
      // it drops straight under the button. Use bar-relative coords —
      // yore-taskbar is the positioning ancestor (position: fixed).
      const barRect = bar.getBoundingClientRect();
      const chevRect = trayToggle.getBoundingClientRect();
      tray.style.right = barRect.right - chevRect.right + "px";
      tray.style.left = "auto";
      const openHandler = (ev: PointerEvent) => {
        const target = ev.target as Node | null;
        if (tray.contains(target) || trayToggle.contains(target)) return;
        tray.classList.remove("mobile-open");
        trayToggle.classList.remove("open");
        document.removeEventListener("pointerdown", openHandler, true);
        trayOpenHandler = null;
      };
      trayOpenHandler = openHandler;
      setTimeout(() => document.addEventListener("pointerdown", openHandler, true), 0);
    } else if (trayOpenHandler) {
      document.removeEventListener("pointerdown", trayOpenHandler, true);
      trayOpenHandler = null;
    }
  });

  // Dock the bar (restores the saved edge) and reserve its strut with the
  // WM. Mobile is pinned to the top edge (Windows CE layout); desktop can
  // drag it to any side — see initTaskbarDrag below.
  initEdge(bar);
  if (!isMobile()) initTaskbarDrag(bar);

  // Start button click — wired in step 8 (start menu). For now dispatch
  // a placeholder event so the click is visible during development.
  start.addEventListener("click", () => {
    document.dispatchEvent(new CustomEvent("yore-start:toggle"));
  });

  initTaskButtons();
  initQuickLaunch();
  initClock();
  initVolume();
  initStartMenu();
  initShowDesktop();
  initTaskbarContextMenu();
  flushTray();
}

// XP-style drag-to-dock: grab an empty part of the bar and drag toward a
// screen edge to re-dock there. The bar follows the cursor's nearest edge
// live; the final edge is persisted on release. A small movement threshold
// keeps an ordinary click on empty bar space from triggering a re-dock.
function initTaskbarDrag(bar: HTMLElement) {
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (!(e.target instanceof Element)) return;
    const t = e.target;
    // Only start from empty bar space — never from an interactive child.
    if (
      t.closest(
        "yore-start-button, yore-task-button, yore-tray-icon, yore-tray, yore-show-desktop, yore-clock, .yore-tray-toggle, yore-quick-launch-icon, .yore-desktop-buzz",
      )
    ) {
      return;
    }
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    bar.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 12) return;
        dragging = true;
        document.body.classList.add("yore-taskbar-dragging");
      }
      const edge = edgeForPoint(ev.clientX, ev.clientY);
      if (edge !== getEdge()) applyEdge(edge, { persist: false });
    };
    const onUp = () => {
      bar.removeEventListener("pointermove", onMove);
      bar.removeEventListener("pointerup", onUp);
      bar.removeEventListener("pointercancel", onUp);
      if (dragging) {
        document.body.classList.remove("yore-taskbar-dragging");
        applyEdge(getEdge(), { persist: true });
      }
    };
    bar.addEventListener("pointermove", onMove);
    bar.addEventListener("pointerup", onUp);
    bar.addEventListener("pointercancel", onUp);
  });
}
