// Show Desktop button — macOS-style "float to edges" toggle. Instead of
// minimizing every window, it slides each visible window toward whichever
// edge of the working area it's closest to, pushing it mostly off-screen
// so only a thin sliver peeks back in. A second click restores every
// window to exactly where it was.
//
// We snapshot the windows (and their resting positions) at float-time so a
// later click brings back the same set in the same place, not whatever
// happens to be open or wherever a window drifted.

import { workingArea } from "../window-manager/index.ts";
import { WINDOW_SEL } from "../window-manager/window-el.ts";

const FLOAT_MS = 300;
// How much of a window stays on-screen after it floats off its edge.
const PEEK = 28;

let snapshot: { win: Element; left: number; top: number; }[] = null; // Array<{ win, left, top }> or null when not floated
let guards: { win: any; handler: (e: any) => void; }[] = []; // Array<{ win, handler }> — capture-phase click interceptors

// Stickies live on the desktop conceptually — they aren't windowed apps the
// user wants to clear out of the way. Skip them so a Show Desktop click
// leaves the sticky notes in place.
function isDesktopWidget(win: { getAttribute: (arg0: string) => string; }) {
  return win.getAttribute("app") === "stickies";
}

function isVisible(win: { classList: { contains: (arg0: string) => any; }; dataset: { closed: string; }; }) {
  return (
    !win.classList.contains("minimized") && win.dataset.closed !== "1" && !isDesktopWidget(win)
  );
}

// Every visible window moves independently — grouped cluster members each
// float to their own nearest corner (they're already positioned together,
// so they travel as a pack).
function visibleWindows() {
  return [...document.querySelectorAll(WINDOW_SEL)].filter(isVisible);
}

// Slide a window to (left, top), animating the move.
function moveWindow(win: Element, left: string | number, top: string | number) {
  win.style.transition = `left ${FLOAT_MS}ms ease, top ${FLOAT_MS}ms ease`;
  win.style.left = left + "px";
  win.style.top = top + "px";
  setTimeout(() => {
    win.style.transition = "";
  }, FLOAT_MS);
}

// Float every visible window off the edge it's closest to, leaving only a
// PEEK-wide sliver showing, clearing the center of the desktop.
function floatToEdges() {
  const visible = visibleWindows();
  if (visible.length === 0) return;
  const wa = workingArea();

  snapshot = [];
  for (const win of visible) {
    const rect = win.getBoundingClientRect();
    snapshot.push({ win, left: rect.left, top: rect.top });

    // Distance from each window edge to the matching working-area edge.
    const dLeft = rect.left - wa.left;
    const dRight = wa.right - (rect.left + rect.width);
    const dTop = rect.top - wa.top;
    const dBottom = wa.bottom - (rect.top + rect.height);
    const min = Math.min(dLeft, dRight, dTop, dBottom);

    // Slide off the nearest edge; the other axis stays put.
    let left = rect.left;
    let top = rect.top;
    if (min === dLeft) left = wa.left - rect.width + PEEK;
    else if (min === dRight) left = wa.right - PEEK;
    else if (min === dTop) top = wa.top - rect.height + PEEK;
    else top = wa.bottom - PEEK;
    moveWindow(win, left, top);
    armRestoreGuard(win);
  }
}

// While floated, a pointerdown on any window restores all of them and is
// swallowed — the click must NOT reach the window's own controls (focus,
// drag, buttons). Capture phase + stopImmediatePropagation beats every
// handler inside the window (including shadow-DOM body content).
function armRestoreGuard(win: Element) {
  const handler = (e: { preventDefault: () => void; stopImmediatePropagation: () => void; }) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    restoreSnapshot();
  };
  win.addEventListener("pointerdown", handler, { capture: true });
  guards.push({ win, handler });
}

function disarmRestoreGuards() {
  for (const { win, handler } of guards) {
    win.removeEventListener("pointerdown", handler, { capture: true });
  }
  guards = [];
}

function restoreSnapshot() {
  disarmRestoreGuards();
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
