// Browser display capabilities exposed as value-level geometry and signals.

export type Dispose = () => void;

export interface ControlBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export function onWindowResize(fn: () => void): Dispose {
  window.addEventListener("resize", fn);
  return () => window.removeEventListener("resize", fn);
}

/** Current page-space bounds of a renderer-owned control id. */
export function controlBounds(id: string): ControlBounds | null {
  const element = document.getElementById(id);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}
