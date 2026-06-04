// Pure focus-stack + z-order banding for the pc-ui v2 window manager.
//
// HOST-REALM file (js/system/**), but deliberately DOM-FREE: every function
// here operates on plain data (instanceKey strings + small WindowMeta structs),
// so the ordering/banding logic is unit-testable under `bun test` without a
// browser. The DOM-coupled orchestration (realized elements, activation hooks,
// modal hosting, the composedPath drag handlers) lives in ./index.ts and calls
// into these helpers.
//
// The z-banding mirrors v1's window-manager: normal windows, stickies, and
// always-on-top windows each ride their own monotonically-increasing band so a
// runaway focus loop can never push a window out of its z-class. The carried
// `js/window-clusters.js` algorithm is unaffected — it only positions windows;
// stacking order is owned here.

// ── Z-index layers ──────────────────────────────────────────────────────────
// Single source of truth (mirrors v1's Z map). Each band auto-increments from
// its base and wraps back inside its band so it can't escape into the next.
export const Z = Object.freeze({
  background: 0, // wallpaper / canvas-grid
  desktop: 10, // desktop icons
  sticky: 50, // sticky window band — own counter, capped < windowBase
  windowBase: 100, // normal window band — auto-incremented from here
  alwaysOnTop: 700, // always-on-top band — capped < modal
  modal: 1500, // modal/sheet overlays — above taskbar (1000) so scrims cover chrome
  taskbar: 1000, // taskbar — always above window bands below
  popup: 1700, // menus / toasts / popovers / tooltips — above modal, below saver
  saver: 2000, // screensaver canvas — above taskbar + all windows (mirrors v1 --z-saver: 2000)
});

// Allocator bands, each a [base, ceiling) half-open range. Counters wrap inside
// their band so an endless stack of focus/open events stays in-class. The three
// WINDOW bands are picked by bandOf(); the `popup` band is the single z source
// for every floating popup (the WM's popupZ() allocates from it — the
// renderer-agnostic "WM owns all z" rule; no popup hardcodes a z).
export type WindowBand = "window" | "sticky" | "alwaysOnTop";
export type ZBand = WindowBand | "popup";

const BAND_RANGE: Record<ZBand, { base: number; ceiling: number }> = {
  window: { base: Z.windowBase, ceiling: Z.alwaysOnTop },
  sticky: { base: Z.sticky, ceiling: Z.windowBase },
  alwaysOnTop: { base: Z.alwaysOnTop, ceiling: Z.modal },
  popup: { base: Z.popup, ceiling: Z.saver },
};

// A monotonic per-band z-counter. Returns the next z within the band, wrapping
// to base+1 when it would collide with the band ceiling.
export function createZAllocator() {
  const next: Record<ZBand, number> = {
    window: Z.windowBase,
    sticky: Z.sticky,
    alwaysOnTop: Z.alwaysOnTop,
    popup: Z.popup,
  };
  return {
    next(band: ZBand): number {
      const { base, ceiling } = BAND_RANGE[band];
      next[band]++;
      if (next[band] >= ceiling) next[band] = base + 1;
      return next[band];
    },
    // Test/inspection hook: current head of each band.
    peek(band: ZBand): number {
      return next[band];
    },
  };
}

export function bandOf(meta: { sticky?: boolean; alwaysOnTop?: boolean }): WindowBand {
  if (meta.sticky) return "sticky";
  if (meta.alwaysOnTop) return "alwaysOnTop";
  return "window";
}

// ── Focus stack (pure) ────────────────────────────────────────────────────
// The activation stack is an ordered list of instanceKeys, most-recently
// activated LAST. These helpers are pure transforms over that list — the
// orchestrator owns the canonical array and the side effects (z assignment,
// onActivate/onDeactivate hooks).

// Move `key` to the top of the stack (most-recently-active). Idempotent: a key
// already on top stays on top; a key elsewhere is lifted; a new key is pushed.
// Returns a NEW array (never mutates the input) so callers diff old vs new to
// decide which windows changed activation.
export function raise(stack: readonly string[], key: string): string[] {
  const without = stack.filter((k) => k !== key);
  without.push(key);
  return without;
}

// Remove `key` from the stack entirely (close / unregister).
export function drop(stack: readonly string[], key: string): string[] {
  return stack.filter((k) => k !== key);
}

// The currently-active key: the top of the stack that is still eligible.
// `eligible` lets the orchestrator exclude minimized / disconnected / sticky
// windows (a sticky is a background band, never "the active window"). Returns
// null when nothing qualifies.
export function topMost(
  stack: readonly string[],
  eligible: (key: string) => boolean = () => true,
): string | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (eligible(stack[i])) return stack[i];
  }
  return null;
}

// The next window to focus after the current one is closed/minimized: the
// most-recently-active still-eligible key, EXCLUDING `excludeKey` (the one
// being removed). Mirrors v1's focusPrevious intent without the DOM walk.
export function focusPrevious(
  stack: readonly string[],
  eligible: (key: string) => boolean,
  excludeKey?: string,
): string | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    const k = stack[i];
    if (k === excludeKey) continue;
    if (eligible(k)) return k;
  }
  return null;
}
