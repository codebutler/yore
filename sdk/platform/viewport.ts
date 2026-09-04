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
}

export function viewport(): Viewport {
  const environment = globalThis as typeof globalThis & ViewportEnvironment;
  return {
    width: Math.max(0, environment.innerWidth ?? 0),
    height: Math.max(0, environment.innerHeight ?? 0),
  };
}
