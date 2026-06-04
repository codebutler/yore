// Visual-kind manager — mutual exclusion + lifecycle tracking for wallpapers and
// screensavers. Only one visual may be active at a time (mirrors v1's VISUAL_KINDS
// check + stopApp in app-registry.js). Savers sit above wallpapers on their own
// z-band (Z.saver); the manager enforces stop-previous-before-start-new regardless
// of kind so they don't stack.
//
// HOST REALM: DOM-aware (manages canvas elements + grid visibility). Not sandboxed.

import { Z } from "/js/runtime/chrome-host/window-manager/focus-stack.ts";

/** A running visual instance (wallpaper or saver). */
interface ActiveVisual {
  /** Registry id. */
  id: string;
  /** Canvas element appended to document.body. */
  canvas: HTMLCanvasElement;
  /** Cancels the app's animation loop (returned by the app's stop() call path). */
  stop(): void;
}

let active: ActiveVisual | null = null;

/**
 * Start a visual app, stopping the previous one first. Appends a full-viewport
 * canvas to document.body at the correct z-index for `kind`. Hides the blueprint
 * grid canvas while the wallpaper is active; restores it on stop.
 *
 * Returns the canvas element for the caller (launch-visual.ts) to bind the
 * canvas facade to.
 */
export function startVisual(
  id: string,
  kind: "wallpaper" | "saver",
  stopFn: () => void,
): HTMLCanvasElement {
  // Stop whatever is currently running (if anything).
  if (active) stopVisual();

  // Determine z-index: wallpapers share the blueprint grid's background band;
  // savers float above the taskbar at Z.saver.
  const zIndex = kind === "saver" ? Z.saver : Z.background;

  // Create the full-viewport canvas, click-through.
  const canvas = document.createElement("canvas");
  canvas.setAttribute("data-visual-canvas", id);
  canvas.style.cssText =
    `position:fixed;inset:0;width:100%;height:100%;` +
    `z-index:${zIndex};pointer-events:none;`;
  // Size canvas backing store to the viewport (DPR-aware).
  sizeToDpr(canvas);
  document.body.appendChild(canvas);

  // Hide the blueprint grid while a wallpaper is active (wallpaper owns the
  // background; grid and wallpaper at the same z-index would race).
  if (kind === "wallpaper") {
    const grid = document.querySelector<HTMLElement>("[data-desktop-grid]");
    if (grid) grid.style.display = "none";
  }

  active = { id, canvas, stop: stopFn };
  return canvas;
}

/** Stop the current visual, remove its canvas, restore the blueprint grid. */
export function stopVisual(): void {
  if (!active) return;
  try {
    active.stop();
  } catch (err) {
    console.error("[visual-manager] stop threw", err);
  }
  active.canvas.remove();
  // Restore the blueprint grid (hidden by a wallpaper).
  const grid = document.querySelector<HTMLElement>("[data-desktop-grid]");
  if (grid) grid.style.display = "";
  active = null;
}

/** Id of the currently-active visual, or null. */
export function currentVisualId(): string | null {
  return active?.id ?? null;
}

// ── Resize handling ──────────────────────────────────────────────────────────
// The manager installs a shared ResizeObserver on the body so every active canvas
// is kept pixel-accurate. Called once during module init; the observer is
// ref-counted by the `active` slot (only one canvas to observe at a time).

function sizeToDpr(canvas: HTMLCanvasElement): void {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
}

// Resize observer fires when the body changes size. Keeps the active canvas
// sized without a separate listener per-canvas.
const ro = new ResizeObserver(() => {
  if (active) sizeToDpr(active.canvas);
});
ro.observe(document.documentElement);
