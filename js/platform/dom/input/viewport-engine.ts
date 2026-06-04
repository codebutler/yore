// Viewport engine (DOM target) — reads the host viewport size + resize events.
//
// A NO-DOM SES compartment cannot read globalThis.innerWidth/innerHeight (those
// globals are absent). This engine reads them host-side and hands back plain
// numbers (a frozen {@link ViewportSize}); the resize callback receives the same
// frozen pair — no Window, Event, or ResizeObserver crosses the seam. The
// pc-os/viewport facade delegates here via activePlatform().input. HOST realm.
import type { ViewportSize } from "/js/platform/contract/input.ts";

/** Read current viewport size from the host realm (CSS px). */
export function viewportSize(): ViewportSize {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const g = globalThis as unknown as { innerWidth?: number; innerHeight?: number };
  return Object.freeze({ width: g.innerWidth ?? 0, height: g.innerHeight ?? 0 });
}

/**
 * Register a callback that fires whenever the viewport is resized. Returns a
 * cancel function. `cb` receives only a frozen {@link ViewportSize} — never a
 * ResizeObserverEntry, Event, or host object.
 */
export function onViewportResize(cb: (s: ViewportSize) => void): () => void {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const g = globalThis as unknown as {
    addEventListener(type: string, handler: () => void): void;
    removeEventListener(type: string, handler: () => void): void;
  };
  function handler(): void {
    try {
      cb(viewportSize());
    } catch (err) {
      console.error("[viewport-engine] onResize callback threw", err);
    }
  }
  g.addEventListener("resize", handler);
  return (): void => { g.removeEventListener("resize", handler); };
}
