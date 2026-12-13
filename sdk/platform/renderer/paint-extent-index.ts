// A small spatial index for a cached window's child extents. Partial repaints
// query only the siblings touching the damaged rect, then restore paint order.
// The first full picture builds it; sparse scene/layout deltas update it.
import { rectsMeet, type PaintExtent } from "./paint-extent.ts";
import type { RetainedScene } from "./retained-scene.ts";
import type { Rect, WidgetId } from "./types.ts";

const CELL = 64;
const MAX_CELLS = 64;

interface Entry {
  parent: WidgetId;
  cells: readonly string[] | null;
}

interface ParentIndex {
  cells: Map<string, Set<WidgetId>>;
  wide: Set<WidgetId>;
  children: readonly WidgetId[];
  order: Map<WidgetId, number>;
}

function cells(rect: Rect): string[] | null {
  if (rect.right <= rect.left || rect.bottom <= rect.top) return [];
  const left = Math.floor(rect.left / CELL),
    right = Math.max(left, Math.floor((rect.right - 1e-6) / CELL)),
    top = Math.floor(rect.top / CELL),
    bottom = Math.max(top, Math.floor((rect.bottom - 1e-6) / CELL));
  if ((right - left + 1) * (bottom - top + 1) > MAX_CELLS) return null;
  const result: string[] = [];
  for (let y = top; y <= bottom; y++)
    for (let x = left; x <= right; x++) result.push(`${String(x)},${String(y)}`);
  return result;
}

export class PaintExtentIndex {
  readonly #parents = new Map<WidgetId, ParentIndex>();
  readonly #entries = new Map<WidgetId, Entry>();
  #extents: ReadonlyMap<WidgetId, PaintExtent>;

  constructor(scene: RetainedScene, extents: ReadonlyMap<WidgetId, PaintExtent>) {
    this.#extents = extents;
    scene.walk((node) => {
      this.updateChildren(node.id, node.children);
      if (node.parent !== null) this.update(node.id, node.parent, extents.get(node.id));
    });
  }

  /** The extents the index answers from. */
  get extents(): ReadonlyMap<WidgetId, PaintExtent> {
    return this.#extents;
  }

  /** Answer from `extents` (a newer map of the same nodes): the caller then
   *  updates every entry that differs. */
  retarget(extents: ReadonlyMap<WidgetId, PaintExtent>): void {
    this.#extents = extents;
  }

  /** A changed parent with a large new child list takes the full paint path. */
  canUpdateChildren(id: WidgetId, children: readonly WidgetId[]): boolean {
    const prior = this.#parents.get(id)?.children;
    return prior === children || children.length <= 128;
  }

  updateChildren(id: WidgetId, children: readonly WidgetId[]): void {
    const prior = this.#parents.get(id);
    if (prior?.children === children) return;
    const index = prior ?? { cells: new Map(), wide: new Set(), children, order: new Map() };
    index.children = children;
    index.order = new Map(children.map((child, order) => [child, order]));
    this.#parents.set(id, index);
  }

  remove(id: WidgetId): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    const parent = this.#parents.get(entry.parent);
    if (parent) {
      if (entry.cells === null) parent.wide.delete(id);
      else
        for (const cell of entry.cells) {
          const members = parent.cells.get(cell);
          members?.delete(id);
          if (members?.size === 0) parent.cells.delete(cell);
        }
    }
    this.#entries.delete(id);
  }

  /** Forget a disposed node's own child buckets as well as its parent entry. */
  forget(id: WidgetId): void {
    this.remove(id);
    this.#parents.delete(id);
  }

  update(id: WidgetId, parent: WidgetId, extent: PaintExtent | undefined): void {
    this.remove(id);
    if (extent === undefined) return;
    const index = this.#parents.get(parent);
    if (!index) return;
    const occupied = extent === null ? null : cells(extent);
    if (occupied === null) index.wide.add(id);
    else
      for (const cell of occupied) {
        let members = index.cells.get(cell);
        if (!members) index.cells.set(cell, (members = new Set()));
        members.add(id);
      }
    this.#entries.set(id, { parent, cells: occupied });
  }

  /** Null asks the painter to use its ordinary ordered child list. */
  children(scene: RetainedScene, parentId: WidgetId, rect: Rect): readonly WidgetId[] | null {
    const parent = this.#parents.get(parentId);
    if (!parent) return null;
    const candidates = new Set(parent.wide);
    const occupied = cells(rect);
    if (occupied === null) return null;
    for (const cell of occupied) for (const id of parent.cells.get(cell) ?? []) candidates.add(id);
    const ordered: WidgetId[] = [];
    for (const id of candidates) {
      if (!scene.has(id) || scene.get(id).parent !== parentId) continue;
      const extent = this.#extents.get(id);
      if (extent === undefined || (extent !== null && !rectsMeet(extent, rect))) continue;
      if (!parent.order.has(id)) return null;
      ordered.push(id);
    }
    ordered.sort((a, b) => {
      const z = (scene.get(a).state.layout.zIndex ?? 0) - (scene.get(b).state.layout.zIndex ?? 0);
      if (z) return z;
      const first = parent.order.get(a),
        second = parent.order.get(b);
      if (first === undefined || second === undefined)
        throw new Error("Paint extent index lost its child order");
      return first - second;
    });
    return ordered;
  }

  /** Sparse child candidates whose scroll-free extent contains `(x, y)`, in
   *  paint order. Null falls back to the scene's full child list. */
  childrenAt(
    scene: RetainedScene,
    parentId: WidgetId,
    x: number,
    y: number,
  ): readonly WidgetId[] | null {
    const parent = this.#parents.get(parentId);
    if (!parent) return null;
    const bucket = parent.cells.get(
      `${String(Math.floor(x / CELL))},${String(Math.floor(y / CELL))}`,
    );
    if (!parent.wide.size && !bucket?.size) return [];
    const ordered: WidgetId[] = [];
    const collect = (ids: Iterable<WidgetId>) => {
      for (const id of ids) {
        if (!scene.has(id) || scene.get(id).parent !== parentId) continue;
        const extent = this.#extents.get(id);
        if (
          extent === undefined ||
          (extent !== null &&
            (x < extent.left || x >= extent.right || y < extent.top || y >= extent.bottom))
        )
          continue;
        if (!parent.order.has(id)) return false;
        ordered.push(id);
      }
      return true;
    };
    if (parent.wide.size && !collect(parent.wide)) return null;
    if (bucket?.size && !collect(bucket)) return null;
    if (ordered.length > 1) {
      ordered.sort((a, b) => {
        const z = (scene.get(a).state.layout.zIndex ?? 0) - (scene.get(b).state.layout.zIndex ?? 0);
        if (z) return z;
        const first = parent.order.get(a),
          second = parent.order.get(b);
        if (first === undefined || second === undefined)
          throw new Error("Paint extent index lost its child order");
        return first - second;
      });
    }
    return ordered;
  }
}
