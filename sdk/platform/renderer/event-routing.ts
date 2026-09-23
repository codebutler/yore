// Shadow-boundary event routing policy for the DOM renderer.
//
// This is deliberately expressed over opaque path/root values so it can be
// tested without constructing browser nodes. The renderer supplies actual
// ShadowRoot values and uses the nearest root in the composed path.

export function nearestSurfaceRoot(
  path: readonly unknown[],
  surfaceRoots: ReadonlySet<unknown>,
): unknown | null {
  for (const value of path) {
    if (surfaceRoots.has(value)) return value;
  }
  return null;
}

export function shouldRouteAtRoot(
  path: readonly unknown[],
  root: unknown,
  surfaceRoots: ReadonlySet<unknown>,
): boolean {
  const surfaceRoot = nearestSurfaceRoot(path, surfaceRoots);
  return surfaceRoot === null || surfaceRoot === root;
}

/** One retained node on a click's composed path (nearest first): whether it
 *  owns a press interaction, and whether it is a native check control
 *  (checkbox/radio), which activates without one. `null` = not retained. */
export interface ClickRouteNode {
  readonly press: boolean;
  readonly check: boolean;
}

/** Which node a click is routed from: the nearest one that owns a press OR
 *  is a check control — so a checkbox inside a pressable ancestor (a form
 *  that hears its own Click) still gets its activation instead of losing it
 *  to the ancestor's press — else the nearest retained node. -1 = none. */
export function clickRouteIndex(path: readonly (ClickRouteNode | null)[]): number {
  const owner = path.findIndex((node) => node !== null && (node.press || node.check));
  return owner >= 0 ? owner : path.findIndex((node) => node !== null);
}
