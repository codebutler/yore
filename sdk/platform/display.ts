// Host display capabilities exposed as value-level geometry and signals.

export type Dispose = () => void;

export interface ControlBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayHost {
  onWindowResize(callback: () => void): Dispose;
  controlBounds(id: string): ControlBounds | null;
}

let current: DisplayHost | null = null;

/** Bind the desktop's retained display; unbound browser callers use DOM geometry. */
export function bindDisplayHost(host: DisplayHost): Dispose {
  if (current) throw new Error("Desktop display is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

export function onWindowResize(fn: () => void): Dispose {
  if (current) return current.onWindowResize(fn);
  window.addEventListener("resize", fn);
  return () => window.removeEventListener("resize", fn);
}

/** Current page-space bounds of a renderer-owned control id. */
export function controlBounds(id: string): ControlBounds | null {
  if (current) return current.controlBounds(id);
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
