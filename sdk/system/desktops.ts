import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// Virtual desktops (workspaces) + the Compiz cube transition.
//
// A small fixed set of workspaces; every yore-window belongs to one (tracked in
// `dataset.workspace`, defaulting to whichever desktop was current when the
// window first appeared). Switching desktops hides the windows that don't
// belong to the target and shows those that do — orthogonal to per-window
// minimize state, so it rides on a dedicated `.yore-ws-hidden` class.
//
// When permanent nested hosts are up (`hostsEnabled()`), the switch plays as
// a cube over warm face bitmaps from the desktop host. Otherwise it cuts
// instantly — no reparent-capture middle path.
//
// Triggers: Ctrl+Alt+←/→ (keyboard broker) and a taskbar pager (its own group
// next to Show Desktop).

import {
  listWindowHandles,
  setWindowRevealHook,
  TOPIC_WINDOWS_CHANGED,
} from "./windows/internal/index.ts";
import { emit as busEmit } from "./bus.ts";
import { pushHandler, isTextInput } from "./keyboard.ts";
import { captureDesktopHost, hostsEnabled } from "../platform/renderer/dom/compositor.ts";
import { windowHandle, type WindowHandle } from "../platform/renderer/dom/window.ts";
import { scheduleIdle } from "../platform/renderer/dom/dom.ts";
import type { MenuItem } from "../gui/menu.ts";
import { computed, effect, signal, type Signal } from "../std/signal.ts";
import { Box, accentColor as accent, foregroundColor as fg } from "../gui/toolkit.ts";
import { applyFrameStateFor } from "./windows/internal/semantic-window.ts";

export const NUM_DESKTOPS = 4;

let current = 0;
let animating = false;

function workspaceOf(win: WindowHandle) {
  return win.workspace() ?? current;
}

// Windows with no explicit workspace stick to whatever desktop is current —
// stamp them so a later switch leaves them behind correctly.
function stampUnassigned() {
  for (const win of listWindowHandles()) {
    if (win.workspace() == null) win.setWorkspace(current);
  }
}

export function isOnCurrentWorkspace(win: WindowHandle) {
  return workspaceOf(win) === current;
}

function applyVisibility() {
  for (const win of listWindowHandles()) {
    applyFrameStateFor(win, { offDesktop: workspaceOf(win) !== current });
  }
}

export function currentDesktop() {
  return current;
}

/** True while a cube (or instant) switch is capturing faces / spinning.
 *  Task buttons snap instead of playing enter/leave so each face's bar
 *  already shows that desktop's windows when the overlay lifts. */
export function isDesktopSwitching() {
  return animating;
}

// Move a window to another desktop (used by the window context menu / drag).
export function moveWindowToDesktop(win: WindowHandle, index: number) {
  win.setWorkspace(index);
  if (index !== current) applyFrameStateFor(win, { offDesktop: true });
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// Composite the live desktop into one canvas for a cube face.
// Permanent hosts: flush host visibility (the cube has already covered the
// live desktop) then wait for the screen onpaint so the incoming face is
// the newly selected desktop, not the still-warm outgoing one.
async function captureDesktopFace(opts?: { settleBar?: boolean }) {
  return await captureDesktopHost(opts);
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

// Switch to desktop `target`. Plays the cube when hosts are up + idle. When
// the target is more than one step away, the cube rotates THROUGH the
// desktops in between (each rendered on its own face as it passes), taking
// the shortest path around the ring.
export async function switchToDesktop(target: number) {
  if (animating) return;
  target = ((target % NUM_DESKTOPS) + NUM_DESKTOPS) % NUM_DESKTOPS;
  if (target === current) return;
  stampUnassigned();
  const steps = ringSteps(target);
  const sign = steps > 0 ? 1 : -1;

  if (!hostsEnabled()) {
    current = target;
    applyVisibility();
    updatePager();
    busEmit(TOPIC_WINDOWS_CHANGED);
    return;
  }

  animating = true;
  try {
    const { primeCube, runCube } = await import("../platform/renderer/dom/window-effects-cube.ts");
    const fromFace = await captureDesktopFace();
    if (!fromFace) {
      current = target;
      applyVisibility();
      updatePager();
      busEmit(TOPIC_WINDOWS_CHANGED);
      return;
    }
    // No WebGL (context refused / lost): switch instantly rather than
    // leaving the desktop mid-animation.
    if (!primeCube(fromFace)) {
      current = target;
      applyVisibility();
      updatePager();
      busEmit(TOPIC_WINDOWS_CHANGED);
      return;
    }
    const faces = [{ canvas: fromFace, phi: 0 }];
    for (let j = sign; Math.abs(j) <= Math.abs(steps); j += sign) {
      current = (((current + sign) % NUM_DESKTOPS) + NUM_DESKTOPS) % NUM_DESKTOPS;
      applyVisibility();
      // Task buttons and the pager live in the screen host with the
      // windows. Publish before capture so the incoming face's bar
      // matches that desktop. The cube overlay is already up, so the
      // live composite can change without a flash.
      updatePager();
      busEmit(TOPIC_WINDOWS_CHANGED);
      const face = await captureDesktopFace({ settleBar: true });
      faces.push({ canvas: face || fromFace, phi: (j * Math.PI) / 2 });
    }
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

// ── Taskbar pager ────────────────────────────────────────────────────
// A 2×2 cell grid in its own taskbar group (next to Show Desktop). Clicking a
// square switches to that desktop; right-click picks one from a menu.
let renderedPager: Box | null = null;
let pagerActive: Signal<boolean>[] = [];
let pagerLabel: Signal<string> | null = null;

function updatePager() {
  for (let i = 0; i < pagerActive.length; i++) pagerActive[i].set(i === current);
  pagerLabel?.set(`Desktop ${current + 1} of ${NUM_DESKTOPS}`);
}

export function initVirtualDesktops() {
  let disposed = false;
  // Activating a window that's parked on another desktop (app re-launch,
  // taskbar, etc.) spins the cube back to that desktop instead of doing
  // nothing. Returns true when a switch was kicked off.
  const stopReveal = setWindowRevealHook((win) => {
    const ws = workspaceOf(windowHandle(win));
    if (ws === current) return false;
    switchToDesktop(ws);
    return true;
  });

  updatePager();

  const stopKeys = pushHandler("virtual-desktops", (e) => {
    if (!e.ctrl || !e.alt || e.meta) return false;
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
  // also on first pager hover as a backstop against a very early click.
  if (hostsEnabled()) {
    let warmed = false;
    const warm = () => {
      if (warmed || disposed) return;
      warmed = true;
      import("../platform/renderer/dom/window-effects-cube.ts")
        .then((m) => {
          if (!disposed) return m.warmCube?.();
        })
        .catch(() => {});
    };
    scheduleIdle(warm, 1500);
    renderedPager?.onPointer((event) => {
      if (event.phase === "enter") warm();
    });
  }
  return () => {
    disposed = true;
    try {
      stopKeys();
    } finally {
      stopReveal();
    }
  };
}

export function createDesktopPager(): Box {
  const active = Array.from({ length: NUM_DESKTOPS }, (_, i) => signal(i === current));
  const label = signal(`Desktop ${current + 1} of ${NUM_DESKTOPS}`);
  const grid = new Box().cols(2).gap(2).w(16).h(16).radioGroup();
  for (let i = 0; i < NUM_DESKTOPS; i++) {
    const hovered = signal(false);
    const cell = new Box()
      .rounded(1)
      .color(fg(0.9))
      .size(14)
      .letterSpacing(0.05)
      .lineHeight("18px")
      .cursor("pointer")
      .ariaLabel(`Desktop ${i + 1}`)
      .radioControl()
      .bindCheckedState(active[i])
      .tabIndex(0)
      .bindBackground(
        computed(() =>
          active[i].get() ? accent(hovered.get() ? 1 : 0.95) : fg(hovered.get() ? 0.45 : 0.25),
        ),
      )
      .onPointer((event) => {
        if (event.phase === "enter") hovered.set(true);
        if (event.phase === "leave") hovered.set(false);
      })
      .onClick((event) => {
        event.consume();
        switchToDesktop(i);
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
        void switchToDesktop(i);
        return { type: "consume" };
      });
    grid.child(cell);
  }
  const root = new Box()
    .inlineFlex()
    .items("center")
    .justify("center")
    .h("100%")
    .bindTooltip(label)
    .child(grid)
    .onRightClick((event) => {
      void import("../gui/menu.ts").then(({ openContextMenu }) => {
        const items: MenuItem[] = [];
        for (let i = 0; i < NUM_DESKTOPS; i++) {
          items.push({
            label: `Desktop ${i + 1}`,
            indicator: "radio",
            current: i === current,
            radioGroup: "virtual-desktops",
            action: () => switchToDesktop(i),
          });
        }
        openContextMenu(event.x, event.y, items, desktopEnvironment());
      });
      // The switcher sits in the taskbar. Leaving this click to bubble lets
      // the bar's menu replace the desktop list.
      return { type: "consume" };
    });
  renderedPager = root;
  pagerActive = active;
  pagerLabel = label;
  root.own(effect(() => root.ariaLabel(label.get())));
  root.own(() => {
    if (renderedPager !== root) return;
    renderedPager = null;
    pagerActive = [];
    pagerLabel = null;
  });
  return root;
}
