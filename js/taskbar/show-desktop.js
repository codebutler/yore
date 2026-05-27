// Show Desktop button — toggle that minimizes every visible window and
// restores the same set on next click. Snapshots the windows that were
// visible at minimize-time so a later click brings back exactly those,
// not whatever happens to be open.
//
// Cluster handling falls through to minimizeWindow/restoreWindow, which
// already expand a member to its full group. We snapshot only the lead
// (or any single member) per cluster to avoid double work.

import { minimizeWindow, restoreWindow } from "../window-actions.js";

let snapshot = null; // Array<cb-window> or null when no "desktop shown" state

// Stickies live on the desktop conceptually — they aren't windowed apps
// the user wants to clear out of the way. Skip them so a Show Desktop
// click leaves the sticky notes in place.
function isDesktopWidget(win) {
  return win.getAttribute("app") === "stickies";
}

function isVisible(win) {
  return (
    !win.classList.contains("minimized") && win.dataset.closed !== "1" && !isDesktopWidget(win)
  );
}

// Pick one cb-window per cluster. Non-grouped windows are their own
// cluster of one.
function uniqueClusterMembers(wins) {
  const seenGroups = new Set();
  const out = [];
  for (const w of wins) {
    const g = w.getAttribute("group");
    if (!g) {
      out.push(w);
      continue;
    }
    if (seenGroups.has(g)) continue;
    seenGroups.add(g);
    out.push(w);
  }
  return out;
}

function visibleWindows() {
  return uniqueClusterMembers([...document.querySelectorAll("cb-window")].filter(isVisible));
}

function showDesktop() {
  const visible = visibleWindows();
  if (visible.length === 0) return;
  snapshot = visible;
  for (const w of visible) minimizeWindow(w);
}

function restoreSnapshot() {
  const list = snapshot;
  snapshot = null;
  if (!list) return;
  for (const w of list) {
    if (!w.isConnected) continue;
    restoreWindow(w);
  }
}

export function initShowDesktop() {
  const btn = document.querySelector("cb-show-desktop");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (snapshot) restoreSnapshot();
    else showDesktop();
  });
}
