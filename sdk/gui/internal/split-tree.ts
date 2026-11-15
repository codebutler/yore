// Split trees as pure values: the splits half of a layout tree, shared by
// DockLayout's arrangement (dock-layout-model.ts) and the document grid. A
// tree is splits over leaves the caller defines (any node whose `kind` is not
// "split"). Every edit is path-copying and keeps the identity of each subtree
// it did not touch, so a retained view can key its shells on node identity.
//
// Sizes. A split with a child the size policy says FLEXES is a pixel split:
// that child's size is the constant 1 and every other child is a pixel
// extent. Any other split is a weight split: sizes are relative weights. The
// rule is derived from the tree, never stored. DockLayout's center flexes; a
// document grid has no flexing child, so all of its splits are weight splits.
//
// No widget, renderer, or storage import belongs here: this module loads
// headless under `bun test`.

export type SplitAxis = "x" | "y";
export type SplitSide = "left" | "right" | "top" | "bottom";
export type SplitPath = readonly number[];

/** A leaf is any node whose `kind` is not "split". */
export interface SplitLeaf {
  readonly kind: string;
}

export interface SplitNode<L extends SplitLeaf> {
  readonly kind: "split";
  readonly axis: SplitAxis;
  readonly children: readonly SplitTree<L>[];
  readonly sizes: readonly number[];
}

export type SplitTree<L extends SplitLeaf> = SplitNode<L> | L;

/** Which children size in pixels, and the floors sizes are clamped to. */
export interface SplitSizePolicy<L extends SplitLeaf> {
  /** Whether `node` holds the flexing child of a pixel split. */
  flexes(node: SplitTree<L>): boolean;
  /** Floor for a pixel extent. */
  readonly minPx: number;
  /** Floor for a weight. */
  readonly minWeight: number;
}

export const SPLIT_SIDES: readonly SplitSide[] = ["left", "right", "top", "bottom"];

const SIDE_AXIS: Record<SplitSide, SplitAxis> = { left: "x", right: "x", top: "y", bottom: "y" };
const SIDE_BEFORE: Record<SplitSide, boolean> = {
  left: true,
  top: true,
  right: false,
  bottom: false,
};

export function sideAxis(side: SplitSide): SplitAxis {
  return SIDE_AXIS[side];
}

/** Whether a node inserted on `side` comes before the target. */
export function sideBefore(side: SplitSide): boolean {
  return SIDE_BEFORE[side];
}

export function isSplit<L extends SplitLeaf>(node: SplitTree<L>): node is SplitNode<L> {
  return node.kind === "split";
}

/** Whether `split` sizes in pixels under `policy` (it holds a flexing child). */
export function isPixelSplit<L extends SplitLeaf>(
  split: SplitNode<L>,
  policy: SplitSizePolicy<L>,
): boolean {
  return split.children.some((child) => policy.flexes(child));
}

export function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function finitePositive(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

// ── Queries ─────────────────────────────────────────────────────────────────

export function nodeAt<L extends SplitLeaf>(
  root: SplitTree<L>,
  path: SplitPath,
): SplitTree<L> | null {
  let node: SplitTree<L> = root;
  for (const index of path) {
    if (!isSplit(node)) return null;
    const next: SplitTree<L> | undefined = node.children[index];
    if (!next) return null;
    node = next;
  }
  return node;
}

export function findPath<L extends SplitLeaf>(
  node: SplitTree<L>,
  match: (node: SplitTree<L>) => boolean,
): SplitPath | null {
  if (match(node)) return [];
  if (!isSplit(node)) return null;
  for (let index = 0; index < node.children.length; index++) {
    const found = findPath(requiredItem(node.children, index), match);
    if (found) return [index, ...found];
  }
  return null;
}

/** The leaves under `node`, depth-first. */
export function leavesOf<L extends SplitLeaf>(node: SplitTree<L>): L[] {
  return isSplit(node) ? node.children.flatMap((child) => leavesOf(child)) : [node];
}

// ── Edits (path-copying) ────────────────────────────────────────────────────

/** `root` with the subtree at `path` replaced by `next` (null removes it with
 *  its size). Splits off the path keep their identity; an unknown path
 *  returns `root` itself. Not normalized. */
export function replaceAt<L extends SplitLeaf>(
  root: SplitTree<L>,
  path: SplitPath,
  next: SplitTree<L> | null,
): SplitTree<L> | null {
  if (!path.length) return next;
  if (!isSplit(root)) return root;
  const index = requiredItem(path, 0);
  const rest = path.slice(1);
  const child = root.children[index];
  if (!child) return root;
  const replaced = replaceAt(child, rest, next);
  if (replaced === child) return root;
  const children = root.children.slice();
  const sizes = root.sizes.slice();
  if (replaced) children[index] = replaced;
  else {
    children.splice(index, 1);
    sizes.splice(index, 1);
  }
  return { kind: "split", axis: root.axis, children, sizes };
}

/** Replace the subtree at `path` with a split of `inserted` beside it on
 *  `side`, sized `insertedSize` / `targetSize` in the units the caller's
 *  policy gives that split. Normalizing afterwards merges the new split into
 *  a same-axis parent. An unknown path returns `root`. */
export function insertBeside<L extends SplitLeaf>(
  root: SplitTree<L>,
  path: SplitPath,
  side: SplitSide,
  inserted: SplitTree<L>,
  insertedSize: number,
  targetSize: number,
): SplitTree<L> {
  const target = nodeAt(root, path);
  if (!target) return root;
  const before = SIDE_BEFORE[side];
  const split: SplitNode<L> = {
    kind: "split",
    axis: SIDE_AXIS[side],
    children: before ? [inserted, target] : [target, inserted],
    sizes: before ? [insertedSize, targetSize] : [targetSize, insertedSize],
  };
  return replaceAt(root, path, split) ?? root;
}

/** Rebuild `node` from its normalized children — `children[i]` replaces
 *  `node.children[i]`, null drops it with its size: merge a same-axis child
 *  split into this one (a pixel child keeps its pixel sizes; a weight child
 *  divides the slot it occupied in proportion), collapse to a lone child, and
 *  clamp sizes under `policy`. Returns `node` itself when nothing changed,
 *  and null when no child is left. */
export function normalizeSplit<L extends SplitLeaf>(
  node: SplitNode<L>,
  children: readonly (SplitTree<L> | null)[],
  policy: SplitSizePolicy<L>,
): SplitTree<L> | null {
  const kept: SplitTree<L>[] = [];
  const sizes: number[] = [];
  children.forEach((next, index) => {
    if (!next) return;
    const slot = node.sizes[index];
    if (isSplit(next) && next.axis === node.axis) {
      if (isPixelSplit(next, policy)) {
        kept.push(...next.children);
        sizes.push(...next.sizes);
      } else {
        const total = next.sizes.reduce((sum, size) => sum + finitePositive(size, 1), 0);
        const extent = finitePositive(slot, 1);
        next.children.forEach((grandchild, i) => {
          kept.push(grandchild);
          sizes.push((extent * finitePositive(next.sizes[i], 1)) / total);
        });
      }
      return;
    }
    kept.push(next);
    sizes.push(finitePositive(slot, 1));
  });

  if (!kept.length) return null;
  if (kept.length === 1) return requiredItem(kept, 0);

  const pixel = kept.some((child) => policy.flexes(child));
  const clamped = sizes.map((size, index) => {
    if (pixel)
      return policy.flexes(requiredItem(kept, index))
        ? 1
        : Math.max(policy.minPx, Math.round(size));
    return Math.max(policy.minWeight, size);
  });
  if (sameArray(kept, node.children) && sameArray(clamped, node.sizes)) return node;
  return { kind: "split", axis: node.axis, children: kept, sizes: clamped };
}

/** `root` with the split at `path` given `sizes` (not normalized); `root`
 *  itself when `path` is not a split, the count differs, or a size is not
 *  finite and positive. */
export function resizeAt<L extends SplitLeaf>(
  root: SplitTree<L>,
  path: SplitPath,
  sizes: readonly number[],
): SplitTree<L> {
  const split = nodeAt(root, path);
  if (!split || !isSplit(split) || sizes.length !== split.children.length) return root;
  if (!sizes.every((size) => Number.isFinite(size) && size > 0)) return root;
  return replaceAt(root, path, { ...split, sizes: [...sizes] }) ?? root;
}
import { requiredItem } from "../../std/array.ts";
