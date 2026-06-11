// Right-click menu for the taskbar. Minimal — Win95-ish: Show Desktop
// (minimize every window) + Lock Screen (kick off the screensaver).

import { wireContextMenuKeyboard } from "../context-menu-keyboard.js";
import { listWindows } from "../window-manager/index.js";
import { minimizeWindow } from "../window-actions.js";
import { lockScreen } from "../screensaver-orchestrator.js";
import { openApp } from "../app-registry.js";

const MENU_ID = "taskbar-context-menu";
let activeUnregister = null;

function close() {
  if (activeUnregister) {
    activeUnregister();
    activeUnregister = null;
  }
  document.getElementById(MENU_ID)?.remove();
}

function openAt(x, y) {
  close();
  const menu = document.createElement("div");
  menu.id = MENU_ID;
  menu.className = "cb-context-menu";

  function item(label, onClick) {
    const el = document.createElement("div");
    el.className = "cb-context-menu-item";
    el.textContent = label;
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      close();
      onClick();
    });
    return el;
  }

  const sd = item("Show Desktop", () => {
    for (const win of listWindows()) {
      if (!win.classList.contains("minimized") && !win.dataset.closed) {
        minimizeWindow(win);
      }
    }
  });
  const tm = item("Internals", () => openApp("internals"));
  const lk = item("Lock", () => lockScreen());
  menu.appendChild(sd);
  menu.appendChild(tm);
  menu.appendChild(lk);

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + "px";
  // Flip upward when the menu would overflow the bottom (the common case
  // since the taskbar lives at the bottom). Anchor the menu's BOTTOM 4px
  // above the cursor so the cursor lands in empty space below the menu —
  // not directly on the bottom item, which is Lock Screen. Items fire on
  // pointerdown, so without this offset the next tap immediately locks.
  const fitsBelow = y + rect.height + 8 <= window.innerHeight;
  menu.style.top = (fitsBelow ? Math.max(8, y) : Math.max(8, y - rect.height - 4)) + "px";
  // .cb-context-menu starts at opacity 0 / scale .94; .open triggers the
  // grow-and-fade-in. Without this the menu is invisible but still
  // pointer-active — that's the original "right-click locks the screen"
  // bug: the user couldn't see the menu but their click landed on the
  // Lock Screen row directly under the cursor.
  requestAnimationFrame(() => menu.classList.add("open"));

  activeUnregister = wireContextMenuKeyboard(
    menu,
    [
      {
        el: sd,
        label: "Show Desktop",
        activate: () => {
          for (const win of listWindows()) {
            if (!win.classList.contains("minimized") && !win.dataset.closed) {
              minimizeWindow(win);
            }
          }
        },
      },
      { el: tm, label: "Internals", activate: () => openApp("internals") },
      { el: lk, label: "Lock", activate: () => lockScreen() },
    ],
    close,
  );

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      close();
      document.removeEventListener("pointerdown", onOutside, true);
    }
    document.addEventListener("pointerdown", onOutside, true);
  }, 0);
}

export function initTaskbarContextMenu() {
  const bar = document.querySelector("cb-taskbar");
  if (!bar) return;
  bar.addEventListener("contextmenu", (ev) => {
    const e = /** @type {MouseEvent} */ (ev);
    const tgt = /** @type {HTMLElement} */ (e.target);
    // Don't intercept right-click on tray icons (they have their own
    // onContextMenu hook).
    if (tgt.closest("cb-tray-icon")) return;
    e.preventDefault();
    openAt(e.clientX, e.clientY);
  });
}
