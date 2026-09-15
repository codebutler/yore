/**
 * Paint order for a canvas composite that stands in for CSS stacking.
 *
 * A `<canvas layoutsubtree>` host does not paint its children itself — the
 * compositor draws them one by one, and whatever order that loop runs in IS
 * the paint order. The browser's own z-index sorting never gets a say.
 *
 * Hit testing, meanwhile, still goes through the real DOM, where the hosts
 * ARE z-index-sorted. So a composite that walks children in DOM order splits
 * paint order from hit-test order: raising a window lifts it above its
 * neighbours for clicks while it keeps painting underneath them. Sorting the
 * draw loop with this function is what keeps the two in agreement.
 */

/** Authored z-index as a number; unset / unparseable stacks at 0, like `auto`. */
export function stackLevel(zIndex: string): number {
  const parsed = Number.parseInt(zIndex, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Back-to-front paint order: ascending z-index, ties keeping their input
 * (DOM) order — the same rule CSS applies to positioned siblings.
 */
export function stackingOrder<T>(items: readonly T[], zIndexOf: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index, level: stackLevel(zIndexOf(item)) }))
    .sort((a, b) => a.level - b.level || a.index - b.index)
    .map((entry) => entry.item);
}
