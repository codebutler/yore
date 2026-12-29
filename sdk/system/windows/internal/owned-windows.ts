// Windows that go with the one they belong to, as a program's dialogs and
// palettes do on Yore's Linux desktop: out of sight while it is minimized,
// rolled up or on another desktop, and back in their place with it. Only the
// owner has a taskbar button. What stays above what is the window system's
// (`setOwner`); this follows the owner's frame.
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { computed, effect, untrack } from "../../../std/signal.ts";
import { emit as busEmit } from "../../bus.ts";
import { desktopWindowSystem } from "./desktop-window-binding.ts";
import { TOPIC_WINDOWS_CHANGED } from "./window-system-events.ts";

interface Link {
  readonly owner: Window;
  readonly hidden: () => boolean;
  readonly stop: () => void;
}
const links = new WeakMap<Window, Link>();

/** The window `win` goes with, or null: it is one of its own. */
export function goesWith(win: Window): Window | null {
  const owner = links.get(win)?.owner;
  return owner?.lifecycle === "mounted" ? owner : null;
}

/** The windows `win` goes with, nearest first. */
export function ownersOf(win: Window): readonly Window[] {
  const owners: Window[] = [];
  for (let at = goesWith(win); at && at !== win && !owners.includes(at); at = goesWith(at))
    owners.push(at);
  return owners;
}

/** The window all of `win`'s family goes with; `win` itself without one. */
export const familyLead = (win: Window): Window => ownersOf(win).at(-1) ?? win;

/** Whether `win`, or a window that goes with it, is the active one: what a
 *  taskbar button stands for. */
export function familyActive(win: Window, windows: readonly Window[]): boolean {
  const active = (each: Window) => {
    const state = windowSystem(each).frameState();
    return state.active && !state.minimized;
  };
  return active(win) || windows.some((each) => ownersOf(each).includes(win) && active(each));
}

/** Whether `win` is out of sight with the one it goes with. */
export const hiddenWithOwner = (win: Window): boolean => links.get(win)?.hidden() ?? false;

/** Makes `win` go with `owner`, or (null) stay by itself: then it is shown
 *  where it was, if it went with another. */
export function follow(win: Window, owner: Window | null): void {
  const before = links.get(win);
  if (before?.owner === owner) return;
  before?.stop();
  links.delete(win);
  // One that would go with itself goes with nobody.
  if (!owner || win.lifecycle !== "mounted" || owner === win || ownersOf(owner).includes(win))
    return;

  /** It is out of sight because its owner is. */
  let hidden = false;
  const away = computed(() => {
    const state = windowSystem(owner).watchFrameState();
    if (!state) return null;
    const { visible, closed, minimized, collapsed, offDesktop } = state;
    return `${visible && !closed && !minimized && !collapsed ? "" : "away"} ${String(offDesktop)}`;
  });
  const show = () => {
    if (!hidden) return;
    hidden = false;
    if (win.lifecycle === "mounted" && !windowSystem(win).frameState().closed)
      windowSystem(win).applyFrameState({ visible: true });
  };
  const hide = () => {
    const { visible, active, closed } = windowSystem(win).frameState();
    if (!visible || closed) return;
    hidden = true;
    windowSystem(win).applyFrameState({ visible: false, active: false });
    const system = desktopWindowSystem();
    system.removeFromActiveStack(win);
    if (!active) return;
    // The keys go to what is left of its owners: a titlebar.
    const left = ownersOf(win).find((each) => {
      const state = windowSystem(each).frameState();
      return state.visible && !state.closed && !state.minimized && !state.offDesktop;
    });
    if (left) system.bringToFront(left);
  };
  // It may also be shown first while its owner is away.
  const shown = computed(() => windowSystem(win).watchFrameState()?.visible ?? false);
  const stopFollowing = effect(() => {
    const now = away.get();
    shown.get();
    if (now === null) return;
    untrack(() => {
      if (win.lifecycle !== "mounted") return;
      const offDesktop = now.endsWith("true");
      if (windowSystem(win).frameState().offDesktop !== offDesktop)
        windowSystem(win).applyFrameState({ offDesktop });
      if (now.startsWith("away")) hide();
      else show();
      busEmit(TOPIC_WINDOWS_CHANGED);
    });
  });
  // Minimized by itself it would be nowhere to be found.
  const alone = computed(() => windowSystem(win).watchFrameState()?.minimized ?? false);
  const stopButton = effect(() => {
    const minimized = alone.get();
    untrack(() => {
      if (win.lifecycle !== "mounted") return;
      windowSystem(win).applyFrameState({ taskButtonHidden: !minimized });
      busEmit(TOPIC_WINDOWS_CHANGED);
    });
  });
  const stop = () => {
    stopFollowing();
    stopButton();
    show();
  };
  win.own(stop);
  links.set(win, { owner, hidden: () => hidden, stop });
}
