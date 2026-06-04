// Full-window surface contracts — the visual (wallpaper/screensaver) lifecycle a
// platform target provides. The pc-os/visual facade delegates to the active
// platform's impl. DOM impl: js/platform/dom/surfaces/. Type-only.
//
// VisualHost.startVisual returns the host's drawing surface — for the DOM target a
// `HTMLCanvasElement` (a type-only reference, erased at transpile). A non-DOM
// target returns its own surface type; the pc-os/visual facade projects it to the
// inert DrawSurface before any compartment sees it.

/** Mutually-exclusive full-window visual (wallpaper / screensaver) lifecycle. */
export interface VisualHost {
  /** Start a visual; returns the host drawing surface. `stopFn` runs if displaced. */
  startVisual(id: string, kind: "wallpaper" | "saver", stopFn: () => void): HTMLCanvasElement;
  /** Stop the active visual (restores the default background). */
  stopVisual(): void;
  /** The active visual's id, or null. */
  currentVisualId(): string | null;
}
