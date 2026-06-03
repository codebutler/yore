// pc-os/viewport — inert viewport-size cap for chrome compartments.
//
// A NO-DOM SES compartment cannot read globalThis.innerWidth/innerHeight:
// those globals are absent (the compartment receives only {console,Intl,Temporal}).
// This cap reads them host-side and hands back plain numbers.
//
// SES SAFETY — inert-data contract:
//   OUT to compartment: {width,height} plain-number pair (CSS px).
//   Callback argument: same frozen {width,height} object.
//   NO Window, Event, ResizeObserver, or any DOM-lib type is named in the
//   exported signature or passed across the seam.
//
// Host APIs are reached via `globalThis.*` to satisfy the DOM-ban lint (the
// same convention as pc-os/theme / pc-os/storage / pc-os/pointer).

/** Viewport dimensions in CSS pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Read current viewport size from the host realm (CSS px). */
export function size(): ViewportSize {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const g = globalThis as unknown as { innerWidth?: number; innerHeight?: number };
  return Object.freeze({ width: g.innerWidth ?? 0, height: g.innerHeight ?? 0 });
}

/**
 * Register a callback that fires whenever the viewport is resized.
 * Returns a cancel function. `cb` receives only a frozen {@link ViewportSize} —
 * never a ResizeObserverEntry, Event, or host object.
 */
export function onResize(cb: (s: ViewportSize) => void): () => void {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const g = globalThis as unknown as {
    addEventListener(type: string, handler: () => void): void;
    removeEventListener(type: string, handler: () => void): void;
    innerWidth?: number;
    innerHeight?: number;
  };
  function handler(): void {
    try {
      cb(size());
    } catch (err) {
      console.error("[pc-os/viewport] onResize callback threw", err);
    }
  }
  g.addEventListener("resize", handler);
  return (): void => { g.removeEventListener("resize", handler); };
}
