import { windowSystem } from "../gui/internal/widgets/window.ts";
import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// Virtual desktops (workspaces) + the Compiz cube transition.
//
// A small fixed set of workspaces, with membership owned by semantic windows.
// Switching updates their offDesktop state independently of minimization.
// Each renderer projects the same visibility policy.
//
// When permanent nested hosts are up (`hostsEnabled()`), the switch plays as
// a cube over warm face bitmaps from the desktop host. Otherwise it cuts
// instantly — no reparent-capture middle path.
//
// Triggers: Ctrl+Alt+←/→ (keyboard broker) and a taskbar pager (its own group
// next to Show Desktop).

import {
  listSemanticWindows,
  setWindowRevealHook,
  TOPIC_WINDOWS_CHANGED,
} from "./windows/internal/index.ts";
import { familyLead } from "./windows/internal/owned-windows.ts";
import { emit as busEmit } from "./bus.ts";
import { pushHandler, isTextInput } from "./keyboard.ts";
import { desktopEffects } from "../platform/renderer/desktop-effects.ts";
import type { Window } from "../gui/toolkit.ts";
import { computed, effect, signal, untrack, type Signal } from "../std/signal.ts";
import { Box, Menu, Style, accentColor as accent, foregroundColor as fg } from "../gui/toolkit.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";

export const NUM_DESKTOPS = 4;

let current = 0;
let animating = false;
let workspaces = new WeakMap<Window, number>();
let sessionRevision = 0;
// Bumped whenever the desktop list, the current desktop or a window's desktop
// changes, so a reader in an effect (a Move to Desktop row) follows them.
const placement = signal(0);
function bumpPlacement() {
  placement.set(untrack(() => placement.get()) + 1);
}
// Whether the virtual desktops are running (initVirtualDesktops): without
// them there is one desktop.
let running = false;

/** One virtual desktop, as a menu or palette lists it. */
export interface DesktopInfo {
  /** Its position, from 0. */
  readonly index: number;
  /** What it is called ("Desktop 2"). */
  readonly label: string;
}

/** The virtual desktops, in order: one when they are not running. A reactive read. */
export function desktopList(): readonly DesktopInfo[] {
  placement.get();
  const count = running ? NUM_DESKTOPS : 1;
  return Array.from({ length: count }, (_, index) => ({
    index,
    label: `Desktop ${String(index + 1)}`,
  }));
}

/** The desktop a window is on, from 0. A reactive read. */
export function windowDesktop(win: Window): number {
  placement.get();
  return workspaceOf(win);
}

function workspaceOf(win: Window) {
  const lead = familyLead(win);
  const own = workspaces.get(lead) ?? current;
  // Kept for when it no longer goes with that one.
  if (lead !== win) workspaces.set(win, own);
  return own;
}

// Windows with no explicit workspace stick to whatever desktop is current —
// stamp them so a later switch leaves them behind correctly.
function stampUnassigned() {
  for (const win of listSemanticWindows()) {
    if (!workspaces.has(win)) workspaces.set(win, current);
  }
}

export function isOnCurrentWorkspace(win: Window) {
  return workspaceOf(win) === current;
}

function applyVisibility() {
  for (const win of listSemanticWindows()) {
    windowSystem(win).applyFrameState({ offDesktop: workspaceOf(win) !== current });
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

// Move a window to another desktop (used by the window context menu / drag),
// with all that goes with it.
export function moveWindowToDesktop(win: Window, index: number) {
  const lead = familyLead(win);
  for (const each of new Set([win, ...listSemanticWindows()])) {
    if (each !== win && familyLead(each) !== lead) continue;
    workspaces.set(each, index);
    windowSystem(each).applyFrameState({ offDesktop: index !== current });
  }
  bumpPlacement();
  busEmit(TOPIC_WINDOWS_CHANGED);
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

  const revision = sessionRevision;
  const host = desktopEffects();
  const select = (index: number) => {
    if (revision !== sessionRevision) return;
    current = index;
    bumpPlacement();
    applyVisibility();
    updatePager();
    busEmit(TOPIC_WINDOWS_CHANGED);
  };
  animating = true;
  try {
    const played =
      host.enabled() &&
      (await host.cube(steps, () => {
        select((current + sign + NUM_DESKTOPS) % NUM_DESKTOPS);
      }));
    if (!played) select(target);
  } finally {
    if (revision === sessionRevision) animating = false;
  }
}

export function nextDesktop() {
  const retirement = desktopEnvironment().retirement;
  retirement.own(switchToDesktop(current + 1));
}
export function prevDesktop() {
  const retirement = desktopEnvironment().retirement;
  retirement.own(switchToDesktop(current - 1));
}

// ── Taskbar pager ────────────────────────────────────────────────────
// A 2×2 cell grid in its own taskbar group (next to Show Desktop). Clicking a
// square switches to that desktop; right-click picks one from a menu.
let renderedPager: Box | null = null;
let pagerActive: Signal<boolean>[] = [];
let pagerLabel: Signal<string> | null = null;

function updatePager() {
  for (let i = 0; i < pagerActive.length; i++) pagerActive[i]?.set(i === current);
  pagerLabel?.set(`Desktop ${String(current + 1)} of ${String(NUM_DESKTOPS)}`);
}

export function initVirtualDesktops() {
  const revision = ++sessionRevision;
  current = 0;
  animating = false;
  workspaces = new WeakMap();
  running = true;
  bumpPlacement();
  let disposed = false;
  // Activating a window that's parked on another desktop (app re-launch,
  // taskbar, etc.) spins the cube back to that desktop instead of doing
  // nothing. Returns true when a switch was kicked off.
  const retirement = desktopEnvironment().retirement;
  const stopReveal = setWindowRevealHook((win) => {
    const ws = workspaceOf(win);
    if (ws === current) return false;
    retirement.own(switchToDesktop(ws));
    return true;
  });

  updatePager();

  const stopKeys = pushHandler("virtual-desktops", (e) => {
    // ⌃⌥⇧←/→ tile the active window (its Window commands), not this.
    if (!e.ctrl || !e.alt || e.meta || e.shift) return false;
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

  const warm = () => {
    if (!disposed) desktopEffects().warm();
  };
  warm();
  renderedPager?.onPointer((event) => {
    if (event.phase === "enter") warm();
  });
  return () => {
    if (disposed) return;
    disposed = true;
    if (sessionRevision === revision) {
      sessionRevision++;
      animating = false;
      running = false;
      bumpPlacement();
    }
    try {
      stopKeys();
    } finally {
      stopReveal();
    }
  };
}

export function createDesktopPager(): Box {
  const active = Array.from({ length: NUM_DESKTOPS }, (_, i) => signal(i === current));
  const label = signal(`Desktop ${String(current + 1)} of ${String(NUM_DESKTOPS)}`);
  const grid = new Box().gridCols(2).gap(2).w(16).h(16).radioGroup();
  for (let i = 0; i < NUM_DESKTOPS; i++) {
    const activeCell = active[i];
    if (!activeCell) throw new RangeError(`Missing desktop pager cell ${String(i)}`);
    const hovered = signal(false);
    const cell = widgetKernel(
      new Box()
        .rounded(1)
        .foreground(fg(0.9))
        .size(14)
        .letterSpacing(0.05)
        .lineHeight("18px")
        .cursor("pointer")
        .ariaLabel(`Desktop ${String(i + 1)}`)
        .radioControl()
        .bindCheckedState(activeCell)
        .tabIndex(0)
        // Tab reaches each cell from the taskbar; show which one has it.
        .focusStyle(new Style().focusRing("outside"))
        .bindBackground(
          computed(() =>
            activeCell.get() ? accent(hovered.get() ? 1 : 0.95) : fg(hovered.get() ? 0.45 : 0.25),
          ),
        )
        .onPointer((event) => {
          if (event.phase === "enter") hovered.set(true);
          if (event.phase === "leave") hovered.set(false);
        })
        .onClick((event) => {
          event.consume();
          return switchToDesktop(i);
        }),
    ).onKeyEvent((event) => {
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
        const menu = new Menu();
        for (let i = 0; i < NUM_DESKTOPS; i++)
          menu.add(
            new Menu(`Desktop ${String(i + 1)}`)
              .indicator("radio")
              .checked(i === current)
              .onClick(() => void switchToDesktop(i)),
          );
        openContextMenu(event.x, event.y, menu, desktopEnvironment());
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
