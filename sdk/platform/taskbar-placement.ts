// Where the taskbar sits, as a renderer capability. The shell publishes the
// taskbar's edge and thickness; a renderer that gives the taskbar a frame of
// its own (the DOM compositor's html-in-canvas taskbar host) places that
// frame, and the taskbar then fills it. A renderer that does not lays the
// taskbar out on the desktop like any fixed surface: that is the default, so
// an unbound renderer is "does not own the frame", never a browser guess.

export type TaskbarEdge = "top" | "bottom" | "left" | "right";

export interface TaskbarPlacementHost {
  /** Whether the renderer gives the taskbar a frame of its own to fill. */
  ownsFrame(): boolean;
  /** The taskbar's edge and thickness, for the renderer to place that frame. */
  place(edge: TaskbarEdge, thickness: number): void;
}

const desktopLaidOut: TaskbarPlacementHost = Object.freeze({
  ownsFrame: () => false,
  place: () => {},
});

interface Registration {
  readonly host: TaskbarPlacementHost;
  readonly previous: Registration | null;
  active: boolean;
}
let installed: Registration | null = null;

/** The renderer's placement; returns its release. */
export function registerTaskbarPlacement(host: TaskbarPlacementHost): () => void {
  const registration: Registration = { host, previous: installed, active: true };
  installed = registration;
  return () => {
    if (!registration.active) return;
    registration.active = false;
    if (installed !== registration) return;
    let previous = registration.previous;
    while (previous && !previous.active) previous = previous.previous;
    installed = previous;
  };
}

export function taskbarPlacement(): TaskbarPlacementHost {
  return installed?.host ?? desktopLaidOut;
}
