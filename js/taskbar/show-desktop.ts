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
import { windowHandle } from "../../sdk/platform/window.ts";

const FLOAT_MS = 300;
// How much of a window stays on-screen after it floats off its edge.
const PEEK = 28;

let snapshot: { win: HTMLElement; left: number; top: number }[] | null = null; // Array<{ win, left, top }> or null when not floated
let guards: { win: HTMLElement; handler: (e: PointerEvent) => void }[] = []; // Array<{ win, handler }> — capture-phase click interceptors

// Stickies live on the desktop conceptually — they aren't windowed apps the
// user wants to clear out of the way. Skip them so a Show Desktop click
// leaves the sticky notes in place.
function isDesktopWidget(win: Element) {
  return win.getAttribute("app") === "stickies";
}

function isVisible(win: HTMLElement) {
  return (
    !win.classList.contains("minimized") && win.dataset.closed !== "1" && !isDesktopWidget(win)
  );
}

// Every visible window moves independently — grouped cluster members each
// float to their own nearest corner (they're already positioned together,
// so they travel as a pack).
function visibleWindows() {
  return [...document.querySelectorAll<HTMLElement>(WINDOW_SEL)].filter(isVisible);
}

// Slide a window to (left, top), animating the move.
function moveWindow(win: HTMLElement, left: number, top: number) {
  const box = windowHandle(win).frameNode();
  // Flush current geometry so the upcoming left/top change is a real
  // transition from the resting position (not a no-op against a stale
  // computed style). Required for hosted canvases too — their paint path
  // reads computed left/top each frame while the transition runs.
  void box.offsetWidth;
  box.style.transition = `left ${FLOAT_MS}ms ease, top ${FLOAT_MS}ms ease`;
  windowHandle(win).setFrame({ left, top });
  setTimeout(() => {
    box.style.transition = "";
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
    // Authored frame position (not the DPR-scaled getBoundingClientRect) so
    // the restoring setFrame lands on the same style coords drag/layout use.
    const pos = windowHandle(win).frame();
    const box = windowHandle(win).frameNode().getBoundingClientRect();
    snapshot.push({ win, left: pos.left, top: pos.top });

    // Distance from each window edge to the matching working-area edge —
    // use the on-screen box so "nearest edge" matches what the user sees.
    const dLeft = box.left - wa.left;
    const dRight = wa.right - (box.left + box.width);
    const dTop = box.top - wa.top;
    const dBottom = wa.bottom - (box.top + box.height);
    const min = Math.min(dLeft, dRight, dTop, dBottom);

    // Slide off the nearest edge; the other axis stays put. Destinations
    // are authored CSS coords (same space as the handle's setFrame/frame).
    let left = pos.left;
    let top = pos.top;
    const cssW = pos.width || box.width;
    const cssH = pos.height || box.height;
    if (min === dLeft) left = wa.left - cssW + PEEK;
    else if (min === dRight) left = wa.right - PEEK;
    else if (min === dTop) top = wa.top - cssH + PEEK;
    else top = wa.bottom - PEEK;
    moveWindow(win, left, top);
    armRestoreGuard(win);
  }
}

// While floated, a pointerdown on any window restores all of them and is
// swallowed — the click must NOT reach the window's own controls (focus,
// drag, buttons). Capture phase + stopImmediatePropagation beats every
// handler inside the window (including shadow-DOM body content).
function armRestoreGuard(win: HTMLElement) {
  const handler = (e: PointerEvent) => {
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
  const btn = document.querySelector("yore-show-desktop");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (snapshot) restoreSnapshot();
    else floatToEdges();
  });
}
