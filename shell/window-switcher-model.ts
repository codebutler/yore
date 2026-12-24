// The window switcher's pure decisions: which key presses open or step it,
// which release commits it, and where the highlight goes. Headless so
// `bun test` covers it; shell/window-switcher.ts owns the panel and keys.

import type { ShortcutPlatform } from "../sdk/gui/shortcuts.ts";

/** The modifier held while the switcher is up; releasing it commits. */
export type SwitcherHold = "alt" | "meta" | "ctrl";

export interface SwitcherKey {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
}

export interface SwitcherTrigger {
  readonly hold: SwitcherHold;
  /** 1 steps to less recently used windows, -1 back toward the current one. */
  readonly direction: 1 | -1;
}

/**
 * The chord that opens or steps the switcher, or null. Option+Tab on a Mac,
 * Alt+Tab where the desktop is the computer's own (`ownsAltTab`; elsewhere
 * Windows and Linux keep it, so the page never sees it), and ⌘/Ctrl+`
 * everywhere. Shift reverses any.
 */
export function switcherTrigger(
  e: SwitcherKey,
  platform: ShortcutPlatform,
  ownsAltTab = platform === "mac",
): SwitcherTrigger | null {
  const direction = e.shift ? -1 : 1;
  if (e.code === "Tab" && ownsAltTab && e.alt && !e.ctrl && !e.meta) {
    return { hold: "alt", direction };
  }
  // Physical backquote: Shift+` reads "~" on US layouts and something else
  // on others, so the code is the stable name for the key.
  if (e.code === "Backquote" && !e.alt) {
    const hold: SwitcherHold | null =
      platform === "mac" ? (e.meta && !e.ctrl ? "meta" : null) : e.ctrl && !e.meta ? "ctrl" : null;
    if (hold) return { hold, direction };
  }
  return null;
}

const HOLD_KEYS: Record<SwitcherHold, string> = { alt: "Alt", meta: "Meta", ctrl: "Control" };

/** Whether a key-up of `key` lets go of the switcher's held modifier. */
export function releasesHold(key: string, hold: SwitcherHold): boolean {
  return key === HOLD_KEYS[hold];
}

/** The highlighted index after one step, wrapping round the ends. */
export function stepIndex(index: number, direction: 1 | -1, count: number): number {
  if (count <= 0) return 0;
  return (((index + direction) % count) + count) % count;
}

/**
 * The first highlight: the window used before the current one (so one quick
 * press flips between the two most recent), or the least recent going back.
 * With no window active (the desktop has the focus) the most recent one is
 * not "current", so a forward press lands on it.
 */
export function firstIndex(direction: 1 | -1, count: number, firstIsActive = true): number {
  if (count <= 1) return 0;
  if (direction === -1) return count - 1;
  return firstIsActive ? 1 : 0;
}
