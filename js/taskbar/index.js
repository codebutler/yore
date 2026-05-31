// Mount the bottom taskbar. Stamps the structural children inside
// <cb-taskbar>, registers a bottom strut so the WM keeps windows out of
// the taskbar's pixels, and wires up the start-button click, task
// buttons, tray flush, and clock tick.

import { reserveStrut } from "../window-manager/index.js";
import { isMobile } from "../mobile.js";
import { flushPending as flushTray } from "./tray.js";
import { initClock } from "./clock.js";
import { initVolume } from "./volume.js";
import { initTaskButtons } from "./task-buttons.js";
import { initStartMenu } from "./start-menu.js";
import { initShowDesktop } from "./show-desktop.js";
import { initTaskbarContextMenu } from "./context-menu.js";
import { initQuickLaunch } from "./quick-launch.js";
import {
  StartButton,
  ShowDesktopButton,
  Tray,
  Clock,
} from "../lib/pc-ui-dom/widgets/taskbar.js";

export function initTaskbar() {
  const bar = /** @type {HTMLElement} */ (document.querySelector("cb-taskbar"));
  if (!bar) return;

  // Stamp child layout. Manual rather than a template so the slots stay
  // in a known order and CSS can target by tag selectors.
  while (bar.firstChild) bar.removeChild(bar.firstChild);
  const start = StartButton({
    onClick: () => document.dispatchEvent(new CustomEvent("cb-start:toggle")),
  });
  // Quick Launch strip — Win98-style pinned-app launchers between the
  // start button and the task buttons. quick-launch.js owns the icons.
  const quickLaunch = document.createElement("div");
  quickLaunch.className = "cb-quick-launch";
  const tasks = document.createElement("div");
  tasks.className = "cb-tasks";
  const tray = Tray();
  // Mobile-only chevron: hides the tray strip behind a button that
  // pops the icons out under the bar. Always present in the DOM so we
  // don't have to fork the bar's layout — CSS flips visibility based on
  // html.mobile.
  const trayToggle = document.createElement("div");
  trayToggle.className = "cb-tray-toggle";
  trayToggle.setAttribute("role", "button");
  trayToggle.setAttribute("aria-label", "System tray");
  const clock = Clock();
  const showDesktop = ShowDesktopButton();
  bar.appendChild(start);
  bar.appendChild(quickLaunch);
  bar.appendChild(tasks);
  bar.appendChild(trayToggle);
  bar.appendChild(tray);
  bar.appendChild(clock);
  bar.appendChild(showDesktop);

  // Tray-toggle behavior: open/close the tray popover on mobile only.
  // Click anywhere else closes it. Popover is anchored under the chevron
  // (we compute the right offset live since clock/showDesktop widths
  // depend on locale + content).
  let trayOpenHandler = null;
  trayToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = tray.classList.toggle("mobile-open");
    trayToggle.classList.toggle("open", open);
    if (open) {
      // Anchor the popover's right edge to the chevron's right edge so
      // it drops straight under the button. Use bar-relative coords —
      // cb-taskbar is the positioning ancestor (position: fixed).
      const barRect = bar.getBoundingClientRect();
      const chevRect = trayToggle.getBoundingClientRect();
      tray.style.right = barRect.right - chevRect.right + "px";
      tray.style.left = "auto";
      trayOpenHandler = (ev) => {
        if (tray.contains(ev.target) || trayToggle.contains(ev.target)) return;
        tray.classList.remove("mobile-open");
        trayToggle.classList.remove("open");
        document.removeEventListener("pointerdown", trayOpenHandler, true);
        trayOpenHandler = null;
      };
      setTimeout(() => document.addEventListener("pointerdown", trayOpenHandler, true), 0);
    } else if (trayOpenHandler) {
      document.removeEventListener("pointerdown", trayOpenHandler, true);
      trayOpenHandler = null;
    }
  });

  // Reserve the bar's edge with the WM. Function form so display:none
  // (saver-active) collapses the strut automatically. Mobile flips to
  // the top edge (Windows CE layout) — the WM already supports all four.
  reserveStrut({ edge: isMobile() ? "top" : "bottom", size: () => bar.offsetHeight });

  // start-button click handler wired above by StartButton({ onClick: … })
  // — fires the cb-start:toggle event the start-menu module listens for.

  initTaskButtons();
  initQuickLaunch();
  initClock();
  initVolume();
  initStartMenu();
  initShowDesktop();
  initTaskbarContextMenu();
  flushTray();
}
