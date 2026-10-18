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

/** Bind the selected host's display observations and control geometry. */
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

function displayHost(): DisplayHost {
  if (!current) throw new Error("Desktop display host is not bound");
  return current;
}

export function onWindowResize(fn: () => void): Dispose {
  return displayHost().onWindowResize(fn);
}

/** Current page-space bounds of a renderer-owned control id. */
export function controlBounds(id: string): ControlBounds | null {
  return displayHost().controlBounds(id);
}
