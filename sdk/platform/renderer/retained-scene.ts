import type { RenderPatch, RenderSnapshot, WidgetId, WidgetState, WidgetKind } from "./types.ts";
import { copyWindowFramePaperAppearance } from "./window-frame-contract.ts";
import { plainEqual } from "./plain-equal.ts";

export interface SceneNode {
  readonly id: WidgetId;
  readonly kind: WidgetKind;
  readonly state: WidgetState;
  readonly parent: WidgetId | null;
  readonly children: readonly WidgetId[];
}

interface MutableNode {
  id: WidgetId;
  kind: WidgetKind;
  state: WidgetState;
  parent: WidgetId | null;
  children: WidgetId[];
}

function copyState(state: WidgetState): WidgetState {
  return {
    layout: { ...state.layout },
    paint: { ...state.paint },
    content: {
      ...state.content,
      ...(state.content.windowPaper !== undefined
        ? { windowPaper: copyWindowFramePaperAppearance(state.content.windowPaper) }
        : {}),
    },
    control: { ...state.control },
    semantics: { ...state.semantics },
    interactions: { ...state.interactions },
  };
}

/** Whether a snapshot's state holds the values a node already has. Content
 *  can carry large payloads (pixels, documents): each value must be the same
 *  one. The other states are small plain values, compared structurally. */
function sameState(current: WidgetState, next: WidgetState): boolean {
  if (
    !plainEqual(current.layout, next.layout) ||
    !plainEqual(current.paint, next.paint) ||
    !plainEqual(current.control, next.control) ||
    !plainEqual(current.semantics, next.semantics) ||
    !plainEqual(current.interactions, next.interactions)
  )
    return false;
  // An `undefined` value counts as absent, as plainEqual has it.
  const a = current.content as Readonly<Record<string, unknown>>,
    b = next.content as Readonly<Record<string, unknown>>;
  let count = 0;
  for (const key in b) {
    if (b[key] === undefined) continue;
    count++;
    // The scene keeps its own copy of a paper appearance (copyState).
    if (key === "windowPaper" ? !plainEqual(a[key], b[key]) : !Object.is(a[key], b[key]))
      return false;
  }
  for (const key in a) if (a[key] !== undefined) count--;
  return count === 0;
}

function sameIds(a: readonly WidgetId[], b: readonly RenderSnapshot[]): boolean {
  return a.length === b.length && b.every((child, index) => a[index] === child.id);
}

/** Owned semantic scene shared by layout, paint, and input. No native handles. */
export class RetainedScene {
  readonly #nodes = new Map<WidgetId, MutableNode>();
  #disposed = false;
  #revision = 0;
  #structureRevision = 0;
  readonly #appliedListeners = new Set<(patches: readonly RenderPatch[]) => void>();
  readonly rootId: WidgetId;

  constructor(root: RenderSnapshot) {
    this.rootId = root.id;
    this.#validate([root]);
    this.#realize(root, null);
  }

  /** Advances when a patch changes the scene. A state patch that only
   *  repeats current values (a widget re-sending its paint on every pointer
   *  move) does not, so cached layout survives it. */
  get revision(): number {
    return this.#revision;
  }
  get size(): number {
    return this.#nodes.size;
  }
  /** Advances when a patch changes which nodes there are or who holds whom
   *  (children, release, dispose): what a layout's box tree mirrors. */
  get structureRevision(): number {
    return this.#structureRevision;
  }

  get(id: WidgetId): SceneNode {
    this.#assertLive();
    const node = this.#nodes.get(id);
    if (!node) throw new Error(`Unknown scene node ${id}`);
    return node;
  }

  has(id: WidgetId): boolean {
    return !this.#disposed && this.#nodes.has(id);
  }

  /** Back-to-front sibling order shared by the Skia painter and hit testing.
   * Equal levels retain document order, as positioned CSS siblings do. */
  paintChildren(id: WidgetId): readonly WidgetId[] {
    const children = this.get(id).children;
    if (!children.some((child) => (this.get(child).state.layout.zIndex ?? 0) !== 0))
      return children;
    return children
      .map((child, index) => ({ child, index, z: this.get(child).state.layout.zIndex ?? 0 }))
      .sort((a, b) => a.z - b.z || a.index - b.index)
      .map(({ child }) => child);
  }

  walkPaintOrder(visit: (node: SceneNode) => void): void {
    this.#assertLive();
    const traverse = (id: WidgetId) => {
      const node = this.get(id);
      visit(node);
      for (const child of this.paintChildren(id)) traverse(child);
    };
    traverse(this.rootId);
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Scene is disposed");
  }

  #validate(snapshots: readonly RenderSnapshot[], ancestors: readonly WidgetId[] = []): void {
    const seen = new Set<WidgetId>(ancestors);
    const visit = (snapshot: RenderSnapshot) => {
      if (seen.has(snapshot.id)) throw new Error(`Duplicate or cyclic scene node ${snapshot.id}`);
      seen.add(snapshot.id);
      const existing = this.#nodes.get(snapshot.id);
      if (existing && existing.kind !== snapshot.kind)
        throw new Error(`Scene node ${snapshot.id} changed kind`);
      for (const child of snapshot.children) visit(child);
    };
    for (const snapshot of snapshots) visit(snapshot);
  }

  #detach(node: MutableNode): void {
    if (node.parent !== null) {
      const parent = this.#nodes.get(node.parent);
      if (parent) parent.children = parent.children.filter((id) => id !== node.id);
      node.parent = null;
    }
  }

  #realize(snapshot: RenderSnapshot, parent: WidgetId | null): MutableNode {
    let node = this.#nodes.get(snapshot.id);
    if (!node) {
      node = {
        id: snapshot.id,
        kind: snapshot.kind,
        state: copyState(snapshot.state),
        parent: null,
        children: [],
      };
      this.#nodes.set(node.id, node);
    } else {
      this.#detach(node);
      // A children patch re-sends every child it keeps, unchanged or not.
      // Keeping the state object of an unchanged one keeps everything that
      // remembers it by identity — a layout's styles above all (#2014).
      if (!sameState(node.state, snapshot.state)) node.state = copyState(snapshot.state);
      for (const id of node.children) {
        const child = this.#nodes.get(id);
        if (child?.parent === node.id) child.parent = null;
      }
    }
    node.parent = parent;
    for (const child of snapshot.children) this.#realize(child, node.id);
    if (!sameIds(node.children, snapshot.children))
      node.children = snapshot.children.map((child) => child.id);
    return node;
  }

  #forget(id: WidgetId): void {
    const node = this.#nodes.get(id);
    if (!node) return; // Kernel teardown can emit child then parent disposal.
    this.#detach(node);
    for (const child of node.children) this.#forget(child);
    this.#nodes.delete(id);
  }

  /** Hear every batch this scene applies, after it applied it (or as far as
   *  it got: a replica that applies the same batch fails at the same patch).
   *  A layout worker's replica scene follows this one through it (#1974). */
  onApplied(listener: (patches: readonly RenderPatch[]) => void): () => void {
    this.#appliedListeners.add(listener);
    return () => this.#appliedListeners.delete(listener);
  }

  apply(patches: readonly RenderPatch[]): void {
    this.#assertLive();
    try {
      this.#apply(patches);
    } finally {
      for (const listener of this.#appliedListeners) listener(patches);
    }
  }

  #apply(patches: readonly RenderPatch[]): void {
    let changed = false;
    // A batch that throws part-way still advances the revision for what it
    // already changed: cached layout must not outlive that state.
    try {
      for (const patch of patches) {
        if (patch.type === "dispose") {
          this.#forget(patch.id);
          changed = true;
          this.#structureRevision++;
          continue;
        }
        const node = this.#nodes.get(patch.id);
        if (!node) throw new Error(`Patch targets unknown scene node ${patch.id}`);
        if (patch.type === "release") {
          this.#detach(node);
          changed = true;
          this.#structureRevision++;
          continue;
        }
        if (patch.type === "children") {
          const ancestors: WidgetId[] = [node.id];
          let parent = node.parent;
          while (parent !== null) {
            ancestors.push(parent);
            parent = this.#nodes.get(parent)?.parent ?? null;
          }
          this.#validate(patch.children, ancestors);
          changed = true;
          this.#structureRevision++;
          // Detach first, without destroying nodes: later patches in this same
          // batch may move one to a different owner.
          for (const id of node.children) {
            const child = this.#nodes.get(id);
            if (child?.parent === node.id) child.parent = null;
          }
          for (const child of patch.children) this.#realize(child, node.id);
          node.children = patch.children.map((child) => child.id);
        } else {
          const changes =
            patch.type === "content" && patch.changes.windowPaper !== undefined
              ? {
                  ...patch.changes,
                  windowPaper: copyWindowFramePaperAppearance(patch.changes.windowPaper),
                }
              : patch.changes;
          const current = node.state[patch.type];
          const next = { ...current, ...changes };
          // Content can carry large payloads (pixels, documents): it counts as
          // a change unless every value is the same one. The other states are
          // small plain values, compared structurally.
          if (patch.type !== "content") changed ||= !plainEqual(current, next);
          else {
            const before = new Map(Object.entries(current));
            changed ||= Object.entries(changes).some(
              ([key, value]) => !Object.is(value, before.get(key)),
            );
          }
          node.state = { ...node.state, [patch.type]: next };
        }
      }
    } finally {
      if (changed) this.#revision++;
    }
  }

  /** Only attached nodes participate in layout/paint/input; detached nodes are retained. */
  walk(visit: (node: SceneNode) => void): void {
    this.#assertLive();
    const traverse = (id: WidgetId) => {
      const node = this.#nodes.get(id);
      if (!node) return;
      visit(node);
      for (const child of node.children) traverse(child);
    };
    traverse(this.rootId);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#appliedListeners.clear();
    this.#nodes.clear();
    this.#disposed = true;
  }
}
