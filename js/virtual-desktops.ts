// Virtual desktops (workspaces) + the Compiz cube transition.
//
// A small fixed set of workspaces; every cb-window belongs to one (tracked in
// `dataset.workspace`, defaulting to whichever desktop was current when the
// window first appeared). Switching desktops hides the windows that don't
// belong to the target and shows those that do — orthogonal to per-window
// minimize state, so it rides on a dedicated `.cb-ws-hidden` class.
//
// When html-in-canvas nesting is available the desktop is a permanent
// layoutsubtree canvas and the switch plays as a cube over warm face
// bitmaps. With only the flat API (or the flag off) we either reparent-
// capture (legacy) or cut instantly.
//
// Triggers: Ctrl+Alt+←/→ (keyboard broker) and a taskbar buzz (its own group
// next to Show Desktop).

import { listWindows, setWindowRevealHook, TOPIC_WINDOWS_CHANGED } from "./window-manager/index.ts";
import { emit as busEmit } from "./bus.ts";
import { pushHandler, isTextInput } from "./keyboard.ts";
import { isSupported, captureElement, captureDesktopHost, hostsEnabled } from "./html-canvas.ts";
import type { WindowEl } from "./window-manager/window-el.ts";

export const NUM_DESKTOPS = 4;

let current = 0;
let animating = false;

// Last captured face per desktop. Used ONLY as the brief opaque cover over the
// outgoing-face capture (see switchToDesktop) — the cube spin itself always
// uses freshly captured faces, so a slightly-stale cover is swapped to the
// fresh face the instant the cube is primed.
const faceCache = new Map();

function workspaceOf(win: WindowEl) {
  const w = win.dataset.workspace;
  return w == null ? current : parseInt(w, 10) || 0;
}

// Windows with no explicit workspace stick to whatever desktop is current —
// stamp them so a later switch leaves them behind correctly.
function stampUnassigned() {
  for (const win of listWindows()) {
    if (win.dataset.workspace == null) win.dataset.workspace = String(current);
  }
}

export function isOnCurrentWorkspace(win: WindowEl) {
  return workspaceOf(win) === current;
}

function applyVisibility() {
  for (const win of listWindows()) {
    win.classList.toggle("cb-ws-hidden", workspaceOf(win) !== current);
  }
}

export function currentDesktop() {
  return current;
}

// Move a window to another desktop (used by the window context menu / drag).
export function moveWindowToDesktop(win: WindowEl, index: number) {
  win.dataset.workspace = String(index);
  if (index !== current) win.classList.add("cb-ws-hidden");
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// Composite the live desktop into one canvas for a cube face.
//
// With permanent hosts the screen canvas bitmap IS the face — copy it.
// Otherwise fall back to the legacy reparent capture of every #cb-screen
// layer (wallpaper, icons, windows, taskbar, preview stamp).
async function captureDesktopFace() {
  if (hostsEnabled()) {
    const face = captureDesktopHost();
    if (face) return face;
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const screen = document.getElementById("cb-screen");
  if (!screen) return null;
  const layers = [...screen.children];
  if (!layers.length) return null;

  const wrapper = document.createElement("div");
  wrapper.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;margin:0";
  const phs = layers.map(() => document.createComment("cb-layer"));
  layers.forEach((el, i) => el.replaceWith(phs[i]));
  wrapper.append(...layers);
  document.body.appendChild(wrapper);

  let cap;
  try {
    cap = await captureElement(wrapper, {
      rect: { left: 0, top: 0, width: vw, height: vh },
      asContainer: true,
      zIndex: 999,
    });
  } finally {
    layers.forEach((el, i) => phs[i].replaceWith(el));
    wrapper.remove();
  }
  if (!cap) return null;

  const face = document.createElement("canvas");
  face.width = cap.width;
  face.height = cap.height;
  const ctx = face.getContext("2d") as CanvasRenderingContext2D;
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || "#222";
  ctx.fillRect(0, 0, face.width, face.height);
  const grid = document.getElementById("grid") as HTMLCanvasElement | null;
  if (grid && grid.width) ctx.drawImage(grid, 0, 0, face.width, face.height);
  ctx.drawImage(cap, 0, 0, face.width, face.height);
  return face;
}

// Build a full-screen opaque cover to lay over the live screen while the
// outgoing desktop is captured. captureDesktopFace detaches every #cb-screen
// layer into an off-DOM canvas for two frames — during which nothing is
// painted at its place, so the whole screen would blink to the page void. The
// cover hides that blank: it shows the last captured face of `forIndex` when we
// have one (so the cover matches what's on screen), else the wallpaper (grid +
// body bg) as a soft fallback for the first-ever switch. Sits just below the
// cube stage (z 95000) so primeCube draws the fresh face on top before we drop
// the cover.
function makeDesktopCover(forIndex: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const c = document.createElement("canvas");
  c.width = Math.ceil(vw * dpr);
  c.height = Math.ceil(vh * dpr);
  c.style.cssText =
    "position:fixed;inset:0;width:100vw;height:100vh;margin:0;pointer-events:none;z-index:94999";
  const ctx = c.getContext("2d") as CanvasRenderingContext2D;
  const cached = faceCache.get(forIndex);
  if (cached) {
    ctx.drawImage(cached, 0, 0, c.width, c.height);
  } else {
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor || "#222";
    ctx.fillRect(0, 0, c.width, c.height);
    const grid = document.getElementById("grid") as HTMLCanvasElement | null;
    if (grid && grid.width) ctx.drawImage(grid, 0, 0, c.width, c.height);
  }
  return c;
}

// Signed quarter turns from `current` to `target` — the SHORTEST way around
// the ring, so the cube spins whichever direction reaches the target fastest
// (3→0 is +1 forward, 0→3 is −1 backward). A diametric tie (0↔2 on a 4-ring)
// resolves forward.
function ringSteps(target: number) {
  let s = target - current;
  const half = NUM_DESKTOPS / 2;
  while (s > half) s -= NUM_DESKTOPS;
  while (s < -half) s += NUM_DESKTOPS;
  if (s === -half) s += NUM_DESKTOPS; // tie → forward
  return s;
}

// Switch to desktop `target`. Plays the cube when supported + idle. When the
// target is more than one step away, the cube rotates THROUGH the desktops in
// between (each rendered on its own face as it passes), taking the shortest
// path around the ring.
export async function switchToDesktop(target: number) {
  if (animating) return;
  target = ((target % NUM_DESKTOPS) + NUM_DESKTOPS) % NUM_DESKTOPS;
  if (target === current) return;
  stampUnassigned();
  const steps = ringSteps(target);
  const sign = steps > 0 ? 1 : -1;

  if (!isSupported()) {
    current = target;
    applyVisibility();
    updateBuzz();
    busEmit(TOPIC_WINDOWS_CHANGED);
    return;
  }

  animating = true;
  const outgoing = current;
  try {
    const { primeCube, runCube } = await import("./window-effects/cube.ts");
    // Legacy reparent capture blanks the screen for two frames — cover it.
    // Permanent hosts copy the warm screen bitmap, so no cover is needed.
    const warm = hostsEnabled();
    const cover = warm ? null : makeDesktopCover(outgoing);
    if (cover) document.body.appendChild(cover);
    let fromFace;
    try {
      fromFace = await captureDesktopFace();
    } catch (err) {
      cover?.remove();
      throw err;
    }
    if (!fromFace) {
      cover?.remove();
      current = target;
      applyVisibility();
      updateBuzz();
      busEmit(TOPIC_WINDOWS_CHANGED);
      return;
    }
    faceCache.set(outgoing, fromFace);
    primeCube(fromFace);
    cover?.remove();
    const faces = [{ canvas: fromFace, phi: 0 }];
    for (let j = sign; Math.abs(j) <= Math.abs(steps); j += sign) {
      current = (((current + sign) % NUM_DESKTOPS) + NUM_DESKTOPS) % NUM_DESKTOPS;
      applyVisibility();
      const face = await captureDesktopFace();
      if (face) faceCache.set(current, face);
      faces.push({ canvas: face || fromFace, phi: (j * Math.PI) / 2 });
    }
    updateBuzz();
    busEmit(TOPIC_WINDOWS_CHANGED);
    await runCube(faces, steps);
  } finally {
    animating = false;
  }
}

export function nextDesktop() {
  switchToDesktop(current + 1);
}
export function prevDesktop() {
  switchToDesktop(current - 1);
}

// ── Taskbar buzz ────────────────────────────────────────────────────
// A 2×2 cell grid in its own taskbar group (next to Show Desktop). Clicking a
// square switches to that desktop; right-click picks one from a menu.
function buzzEl() {
  return document.querySelector<HTMLElement>("cb-taskbar .cb-desktop-buzz");
}

function renderBuzz() {
  const el = buzzEl();
  if (!el) return;
  el.textContent = "";
  const grid = document.createElement("span");
  grid.className = "cb-buzz";
  for (let i = 0; i < NUM_DESKTOPS; i++) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cb-buzz-cell" + (i === current ? " is-active" : "");
    cell.title = "";
    cell.setAttribute("aria-label", `Desktop ${i + 1}`);
    // Click a square → spin straight to that desktop (rotating through any in
    // between). stopPropagation so the buzz's own click doesn't also fire.
    cell.addEventListener("click", (e) => {
      e.stopPropagation();
      switchToDesktop(i);
    });
    grid.appendChild(cell);
  }
  el.appendChild(grid);
  el.dataset.tooltip = `Desktop ${current + 1} of ${NUM_DESKTOPS}`;
}

function updateBuzz() {
  renderBuzz();
}

export function initVirtualDesktops() {
  // Activating a window that's parked on another desktop (app re-launch,
  // taskbar, etc.) spins the cube back to that desktop instead of doing
  // nothing. Returns true when a switch was kicked off.
  setWindowRevealHook((win: WindowEl) => {
    const ws = workspaceOf(win);
    if (ws === current) return false;
    switchToDesktop(ws);
    return true;
  });

  const el = buzzEl();
  if (el) {
    renderBuzz();
    // Only the squares themselves switch desktops (wired per-cell in
    // renderBuzz); the gaps/background are inert.
    el.addEventListener("contextmenu", async (ev) => {
      const e = /** @type {MouseEvent} */ (ev);
      e.preventDefault();
      e.stopPropagation();
      const { openContextMenu } = await import("../sdk/gui/menu.ts");
      /** @type {import("../sdk/gui/menu.ts").MenuItem[]} */
      const items: import("../sdk/gui/menu.ts").MenuItem[] = [];
      for (let i = 0; i < NUM_DESKTOPS; i++) {
        items.push({
          label: `Desktop ${i + 1}`,
          indicator: /** @type {"radio"} */ ("radio"),
          current: i === current,
          radioGroup: "virtual-desktops",
          action: () => switchToDesktop(i),
        });
      }
      openContextMenu(e.clientX, e.clientY, items);
    });
  }

  pushHandler("virtual-desktops", (e) => {
    if (!e.ctrlKey || !e.altKey || e.metaKey) return false;
    if (isTextInput(e)) return false;
    if (e.key === "ArrowRight") {
      nextDesktop();
      return true;
    }
    if (e.key === "ArrowLeft") {
      prevDesktop();
      return true;
    }
    return false;
  });

  // Pre-warm the cube (load the module + compile its WebGL shaders + run one
  // throwaway draw) so the first desktop switch never stalls. Kick it off as
  // soon as the browser is idle after boot — earlier than a fixed timer — and
  // also on first buzz hover as a backstop against a very early click.
  if (isSupported()) {
    let warmed = false;
    const warm = () => {
      if (warmed) return;
      warmed = true;
      import("./window-effects/cube.ts").then((m) => m.warmCube?.()).catch(() => {});
    };
    const ric = window.requestIdleCallback;
    if (ric) ric(warm, { timeout: 1500 });
    else setTimeout(warm, 800);
    if (el) el.addEventListener("pointerenter", warm, { once: true });
  }
}
