// Show Desktop button — Exposé-style "float to edges" toggle. Instead of
// minimizing every window, it slides each visible window outward to the
// nearest corner of the working area so the center of the desktop is
// revealed. A second click restores every window to exactly where it was.
//
// We snapshot the windows (and their resting positions) at float-time so a
// later click brings back the same set in the same place, not whatever
// happens to be open or wherever a window drifted.

import { workingArea } from "../window-manager/index.js";

const FLOAT_MS = 300;

let snapshot = null; // Array<{ win, left, top }> or null when not floated

// Stickies live on the desktop conceptually — they aren't windowed apps the
// user wants to clear out of the way. Skip them so a Show Desktop click
// leaves the sticky notes in place.
function isDesktopWidget(win) {
  return win.getAttribute("app") === "stickies";
}

function isVisible(win) {
  return (
    !win.classList.contains("minimized") && win.dataset.closed !== "1" && !isDesktopWidget(win)
  );
}

// Every visible window moves independently — grouped cluster members each
// float to their own nearest corner (they're already positioned together,
// so they travel as a pack).
function visibleWindows() {
  return [...document.querySelectorAll("cb-window")].filter(isVisible);
}

// Slide a window to (left, top), animating the move.
function moveWindow(win, left, top) {
  win.style.transition = `left ${FLOAT_MS}ms ease, top ${FLOAT_MS}ms ease`;
  win.style.left = left + "px";
  win.style.top = top + "px";
  setTimeout(() => {
    win.style.transition = "";
  }, FLOAT_MS);
}

// Float every visible window outward to the nearest corner of the working
// area, clearing the center of the desktop.
function floatToEdges() {
  const visible = visibleWindows();
  if (visible.length === 0) return;
  const wa = workingArea();
  const cx = (wa.left + wa.right) / 2;
  const cy = (wa.top + wa.bottom) / 2;

  snapshot = [];
  for (const win of visible) {
    const rect = win.getBoundingClientRect();
    snapshot.push({ win, left: rect.left, top: rect.top });

    const winCx = rect.left + rect.width / 2;
    const winCy = rect.top + rect.height / 2;
    // Push toward whichever horizontal/vertical edge the window already
    // leans to, clamping its far edge against the working area.
    const left = winCx < cx ? wa.left : Math.max(wa.left, wa.right - rect.width);
    const top = winCy < cy ? wa.top : Math.max(wa.top, wa.bottom - rect.height);
    moveWindow(win, left, top);
  }
}

function restoreSnapshot() {
  const list = snapshot;
  snapshot = null;
  if (!list) return;
  for (const { win, left, top } of list) {
    if (!win.isConnected) continue;
    moveWindow(win, left, top);
  }
}

export function initShowDesktop() {
  const btn = document.querySelector("cb-show-desktop");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (snapshot) restoreSnapshot();
    else floatToEdges();
  });
}
