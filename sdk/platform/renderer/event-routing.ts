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
