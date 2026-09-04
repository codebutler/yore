// Renderer-neutral viewport capability.
//
// GUI geometry consumes only this value shape. The browser implementation is
// deliberately kept in the platform layer so sdk/gui does not import the DOM
// event/element helpers just to read the available viewport size.

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

interface ViewportEnvironment {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly scrollY?: number;
}

const resizeListeners = new Set<() => void>();
/** Subscribe to native viewport changes without exposing a browser event. */
export function onViewportResize(listener: () => void): () => void {
  resizeListeners.add(listener);
  return () => resizeListeners.delete(listener);
}

// The browser adapter owns the event; this tiny bridge keeps policy modules
// renderer-neutral. Workers simply have no resize event to install.
const environment = globalThis as typeof globalThis & {
  addEventListener?: (type: string, listener: () => void) => void;
};
environment.addEventListener?.("resize", () => {
  for (const listener of resizeListeners) listener();
});

/** Current vertical page scroll offset in CSS pixels. */
export function verticalScrollOffset(): number {
  const environment = globalThis as typeof globalThis & ViewportEnvironment;
  return environment.scrollY ?? 0;
}

export function viewport(): Viewport {
  const environment = globalThis as typeof globalThis & ViewportEnvironment;
  return {
    width: Math.max(0, environment.innerWidth ?? 0),
    height: Math.max(0, environment.innerHeight ?? 0),
  };
}
