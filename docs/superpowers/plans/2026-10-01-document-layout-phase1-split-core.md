# DocumentLayout Phase 1 — Extract the Split Core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the split-tree model operations and the retained split view out of DockLayout into two shared modules, with no behaviour change, so the document grid (Phase 2) can reuse them.

**Architecture:** `sdk/gui/internal/split-tree.ts` is a pure, generic split tree (splits over caller-defined leaves) with a size policy that says which child flexes; DockLayout's "center split" rule becomes that policy. `sdk/gui/internal/split-shell.ts` is the retained view of one split node (slots, dividers, live sizing, shape reuse), parameterised by the same policy. `dock-layout-model.ts` and `DockLayout` are re-implemented on top of them; their public API, persisted format and rendering stay identical.

**Tech Stack:** TypeScript (strict, `tsconfig.json`), the retained `sdk/gui` toolkit, `bun test` with the `RecordingRenderer`, agent-browser for visual parity.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` (Phase 1 of "Phasing").

## Global Constraints

- No behaviour change: every existing test in `sdk/gui/internal/dock-layout-model.test.ts` and `sdk/gui/internal/widgets/dock-layout.test.ts` passes unmodified.
- The public exports of `sdk/gui/toolkit.ts` from `dock-layout-model.ts` (`closePanel`, `dockCenter`, `dockLayout`, `dockSplit`, `dockTabs`, `floatPanel`, `pinPanel`, `DockFloatRect`, `DockLayoutValue`, `DockSide`, `DockTree`) keep their names and shapes.
- `split-tree.ts` imports nothing (no widget, renderer, storage) and loads headless under `bun test`.
- Both new modules live under `sdk/gui/internal/` (private; apps cannot import them).
- `.ts` ↔ `.ts` imports use explicit `.ts` extensions.
- Gates before pushing: `bun run lint` (zero warnings), `bun run format:check`, `bun run typecheck`, and targeted `bun test` on the touched directories. Do not run the full `bun test` locally (the CI host is shared).
- Never `git add -A`; stage files by path.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A dock layout persisted by `main` (`yore-dock.<key>` in localStorage) must parse to the same value after the change — `serialize` output and `parse` behaviour are byte-identical. (Task 2 pins it with a round-trip of a fixed JSON string.)
2. `normalize` must return the *same object* when nothing changed, and keep untouched subtrees' identity — DockLayout keys its retained shells on node identity, so a lost identity silently rebuilds frames and drops scroll/caret. (Task 1 and Task 2 pin it.)
3. Merging a weight sub-split into a weight parent must divide the parent slot proportionally; merging a pixel (center) sub-split must keep its pixel sizes. (Task 1 pins both.)
4. A divider drag that is cancelled (pointer capture lost) must restore the sizes captured at drag start, and a commit must report the live sizes once. (Task 3 pins it.)
5. A split shell whose slots already hold the same children in order must be adopted in place (not rebuilt) after a resize or a tab activation elsewhere. (Task 3 pins `adoptSplitShell`; Task 4 relies on DockLayout's existing "re-dock moves the retained content" test.)

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `sdk/gui/internal/split-tree.ts` | Create | Generic, pure split-tree values and path-copying edits; size policy. |
| `sdk/gui/internal/split-tree.test.ts` | Create | Headless tests for the above. |
| `sdk/gui/internal/split-shell.ts` | Create | Retained view of one split node: slots, dividers, sizing, reuse. |
| `sdk/gui/internal/split-shell.test.ts` | Create | Recording-renderer tests for the above. |
| `sdk/gui/internal/dock-layout-model.ts` | Modify | Re-implement split handling on `split-tree.ts`; export `DockLeaf` and `DOCK_SIZE_POLICY`. |
| `sdk/gui/internal/dock-layout-model.test.ts` | Modify | Add the persisted-format round-trip test (Review Focus 1). |
| `sdk/gui/internal/widgets/dock-layout.ts` | Modify | Render splits through `split-shell.ts`; delete `#buildSplit`, `#applySizes`, `#buildDivider`. |
| `blog/2026-10-01-<slug>.md` | Create | The session's blog post (Task 6). |

---

### Task 1: The pure split tree

**Files:**
- Create: `sdk/gui/internal/split-tree.ts`
- Test: `sdk/gui/internal/split-tree.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces (used by Tasks 2–4 and Phase 2):
  ```ts
  export type SplitAxis = "x" | "y";
  export type SplitSide = "left" | "right" | "top" | "bottom";
  export type SplitPath = readonly number[];
  export interface SplitLeaf { readonly kind: string }
  export interface SplitNode<L extends SplitLeaf> { kind: "split"; axis: SplitAxis; children: readonly SplitTree<L>[]; sizes: readonly number[] }
  export type SplitTree<L extends SplitLeaf> = SplitNode<L> | L;
  export interface SplitSizePolicy<L extends SplitLeaf> { flexes(node: SplitTree<L>): boolean; readonly minPx: number; readonly minWeight: number }
  export const SPLIT_SIDES: readonly SplitSide[];
  export function sideAxis(side: SplitSide): SplitAxis;
  export function sideBefore(side: SplitSide): boolean;
  export function isSplit<L>(node: SplitTree<L>): node is SplitNode<L>;
  export function isPixelSplit<L>(split: SplitNode<L>, policy: SplitSizePolicy<L>): boolean;
  export function sameArray<T>(a: readonly T[], b: readonly T[]): boolean;
  export function finitePositive(value: number | undefined, fallback: number): number;
  export function nodeAt<L>(root: SplitTree<L>, path: SplitPath): SplitTree<L> | null;
  export function findPath<L>(node: SplitTree<L>, match: (node: SplitTree<L>) => boolean): SplitPath | null;
  export function leavesOf<L>(node: SplitTree<L>): L[];
  export function replaceAt<L>(root: SplitTree<L>, path: SplitPath, next: SplitTree<L> | null): SplitTree<L> | null;
  export function insertBeside<L>(root: SplitTree<L>, path: SplitPath, side: SplitSide, inserted: SplitTree<L>, insertedSize: number, targetSize: number): SplitTree<L>;
  export function normalizeSplit<L>(node: SplitNode<L>, children: readonly (SplitTree<L> | null)[], policy: SplitSizePolicy<L>): SplitTree<L> | null;
  export function resizeAt<L>(root: SplitTree<L>, path: SplitPath, sizes: readonly number[]): SplitTree<L>;
  ```
  (`L extends SplitLeaf` on every generic.)

- [ ] **Step 1: Write the failing tests**

Create `sdk/gui/internal/split-tree.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import {
  findPath,
  insertBeside,
  isPixelSplit,
  leavesOf,
  nodeAt,
  normalizeSplit,
  replaceAt,
  resizeAt,
  sideAxis,
  sideBefore,
  type SplitNode,
  type SplitSizePolicy,
  type SplitTree,
} from "./split-tree.ts";

interface Leaf {
  readonly kind: "leaf";
  readonly id: string;
  readonly flex?: boolean;
}
type Tree = SplitTree<Leaf>;

const leaf = (id: string, flex = false): Leaf => ({ kind: "leaf", id, flex });
const split = (axis: "x" | "y", children: Tree[], sizes: number[]): SplitNode<Leaf> => ({
  kind: "split",
  axis,
  children,
  sizes,
});

function flexes(node: Tree): boolean {
  return node.kind === "split" ? node.children.some(flexes) : node.flex === true;
}
const WEIGHTS: SplitSizePolicy<Leaf> = { flexes: () => false, minPx: 80, minWeight: 0.05 };
const PIXELS: SplitSizePolicy<Leaf> = { flexes, minPx: 80, minWeight: 0.05 };

function ids(node: Tree): unknown {
  return node.kind === "split" ? { [node.axis]: node.children.map(ids) } : node.id;
}

describe("navigation", () => {
  const a = leaf("a");
  const b = leaf("b");
  const c = leaf("c");
  const root = split("x", [a, split("y", [b, c], [1, 1])], [1, 1]);

  test("nodeAt walks a path and returns null off the tree", () => {
    expect(nodeAt(root, [])).toBe(root);
    expect(nodeAt(root, [1, 0])).toBe(b);
    expect(nodeAt(root, [1, 5])).toBeNull();
    expect(nodeAt(root, [0, 0])).toBeNull();
  });

  test("findPath finds the first match depth-first", () => {
    expect(findPath(root, (n) => n === c)).toEqual([1, 1]);
    expect(findPath(root, () => false)).toBeNull();
  });

  test("leavesOf lists leaves depth-first", () => {
    expect(leavesOf(root)).toEqual([a, b, c]);
  });

  test("sides map to axis and order", () => {
    expect([sideAxis("left"), sideAxis("top")]).toEqual(["x", "y"]);
    expect([sideBefore("left"), sideBefore("right")]).toEqual([true, false]);
  });
});

describe("edits keep untouched identity", () => {
  test("replaceAt copies only the changed path", () => {
    const right = split("y", [leaf("b"), leaf("c")], [1, 1]);
    const root = split("x", [leaf("a"), right], [1, 1]);
    const next = replaceAt(root, [0], leaf("z")) as SplitNode<Leaf>;
    expect(ids(next)).toEqual({ x: ["z", { y: ["b", "c"] }] });
    expect(next.children[1]).toBe(right);
  });

  test("replaceAt with null removes the child and its size", () => {
    const root = split("x", [leaf("a"), leaf("b"), leaf("c")], [1, 2, 3]);
    const next = replaceAt(root, [1], null) as SplitNode<Leaf>;
    expect(ids(next)).toEqual({ x: ["a", "c"] });
    expect(next.sizes).toEqual([1, 3]);
  });

  test("replaceAt with an unknown path returns the root itself", () => {
    const root = split("x", [leaf("a"), leaf("b")], [1, 1]);
    expect(replaceAt(root, [9], leaf("z"))).toBe(root);
  });

  test("insertBeside wraps the target in a split on the side's axis", () => {
    const b = leaf("b");
    const root = split("x", [leaf("a"), b], [1, 1]);
    const next = insertBeside(root, [1], "top", leaf("n"), 0.3, 0.7) as SplitNode<Leaf>;
    expect(ids(next)).toEqual({ x: ["a", { y: ["n", "b"] }] });
    expect((next.children[1] as SplitNode<Leaf>).sizes).toEqual([0.3, 0.7]);
    const after = insertBeside(root, [1], "right", leaf("n"), 0.3, 0.7) as SplitNode<Leaf>;
    expect((after.children[1] as SplitNode<Leaf>).sizes).toEqual([0.7, 0.3]);
  });

  test("insertBeside with an unknown path returns the root", () => {
    const root = split("x", [leaf("a"), leaf("b")], [1, 1]);
    expect(insertBeside(root, [4], "left", leaf("n"), 1, 1)).toBe(root);
  });

  test("resizeAt sets sizes, and refuses a bad count, a bad size, or a leaf", () => {
    const root = split("x", [leaf("a"), leaf("b")], [1, 1]);
    expect((resizeAt(root, [], [2, 3]) as SplitNode<Leaf>).sizes).toEqual([2, 3]);
    expect(resizeAt(root, [], [1])).toBe(root);
    expect(resizeAt(root, [], [1, 0])).toBe(root);
    expect(resizeAt(root, [], [1, Number.NaN])).toBe(root);
    expect(resizeAt(root, [0], [1, 1])).toBe(root);
  });
});

describe("normalizeSplit", () => {
  test("returns the node itself when nothing changed", () => {
    const node = split("x", [leaf("a"), leaf("b")], [1, 2]);
    expect(normalizeSplit(node, node.children, WEIGHTS)).toBe(node);
  });

  test("drops removed children with their sizes and collapses to a lone child", () => {
    const a = leaf("a");
    const node = split("x", [a, leaf("b"), leaf("c")], [1, 2, 3]);
    const two = normalizeSplit(node, [a, null, node.children[2]!], WEIGHTS) as SplitNode<Leaf>;
    expect(ids(two)).toEqual({ x: ["a", "c"] });
    expect(two.sizes).toEqual([1, 3]);
    expect(normalizeSplit(node, [a, null, null], WEIGHTS)).toBe(a);
    expect(normalizeSplit(node, [null, null, null], WEIGHTS)).toBeNull();
  });

  test("merges a same-axis weight child in proportion to its slot", () => {
    const inner = split("x", [leaf("b"), leaf("c")], [1, 3]);
    const node = split("x", [leaf("a"), inner], [2, 2]);
    const next = normalizeSplit(node, node.children, WEIGHTS) as SplitNode<Leaf>;
    expect(ids(next)).toEqual({ x: ["a", "b", "c"] });
    expect(next.sizes).toEqual([2, 0.5, 1.5]);
  });

  test("merges a same-axis pixel child keeping its pixel sizes", () => {
    const inner = split("x", [leaf("c", true), leaf("p")], [1, 200]);
    const node = split("x", [leaf("l"), inner], [150, 1]);
    const next = normalizeSplit(node, node.children, PIXELS) as SplitNode<Leaf>;
    expect(ids(next)).toEqual({ x: ["l", "c", "p"] });
    expect(next.sizes).toEqual([150, 1, 200]);
  });

  test("a different-axis child is kept, not merged", () => {
    const inner = split("y", [leaf("b"), leaf("c")], [1, 1]);
    const node = split("x", [leaf("a"), inner], [1, 1]);
    expect(normalizeSplit(node, node.children, WEIGHTS)).toBe(node);
  });

  test("clamps pixel extents to minPx and pins the flexing child to 1", () => {
    const node = split("x", [leaf("c", true), leaf("p")], [7, 12.4]);
    const next = normalizeSplit(node, node.children, PIXELS) as SplitNode<Leaf>;
    expect(next.sizes).toEqual([1, 80]);
    expect(isPixelSplit(next, PIXELS)).toBe(true);
  });

  test("clamps weights to minWeight", () => {
    const node = split("x", [leaf("a"), leaf("b")], [0.01, 1]);
    const next = normalizeSplit(node, node.children, WEIGHTS) as SplitNode<Leaf>;
    expect(next.sizes).toEqual([0.05, 1]);
    expect(isPixelSplit(next, WEIGHTS)).toBe(false);
  });

  test("a missing or non-finite slot size falls back to 1", () => {
    const node = split("x", [leaf("a"), leaf("b")], [Number.NaN, -3]);
    const next = normalizeSplit(node, node.children, WEIGHTS) as SplitNode<Leaf>;
    expect(next.sizes).toEqual([1, 1]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test sdk/gui/internal/split-tree.test.ts`
Expected: FAIL — `Cannot find module './split-tree.ts'`.

- [ ] **Step 3: Implement**

Create `sdk/gui/internal/split-tree.ts`:

```ts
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
    const found = findPath(node.children[index]!, match);
    if (found) return [index, ...found];
  }
  return null;
}

/** The leaves under `node`, depth-first. */
export function leavesOf<L extends SplitLeaf>(node: SplitTree<L>): L[] {
  return isSplit(node) ? node.children.flatMap((child) => leavesOf(child)) : [node as L];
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
  const [index, ...rest] = path;
  const child = root.children[index!];
  if (!child) return root;
  const replaced = replaceAt(child, rest, next);
  if (replaced === child) return root;
  const children = root.children.slice();
  const sizes = root.sizes.slice();
  if (replaced) children[index!] = replaced;
  else {
    children.splice(index!, 1);
    sizes.splice(index!, 1);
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
  if (kept.length === 1) return kept[0]!;

  const pixel = kept.some((child) => policy.flexes(child));
  const clamped = sizes.map((size, index) => {
    if (pixel) return policy.flexes(kept[index]!) ? 1 : Math.max(policy.minPx, Math.round(size));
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test sdk/gui/internal/split-tree.test.ts`
Expected: PASS (all tests).

- [ ] **Step 5: Typecheck and lint the new files**

Run: `bun run typecheck && bunx oxlint --max-warnings 0 sdk/gui/internal/split-tree.ts sdk/gui/internal/split-tree.test.ts && bunx oxfmt --check sdk/gui/internal/split-tree.ts sdk/gui/internal/split-tree.test.ts`
Expected: exit 0. If oxfmt reports drift, run `bunx oxfmt sdk/gui/internal/split-tree.ts sdk/gui/internal/split-tree.test.ts` and re-check. (If the repo's format script uses a different oxfmt invocation, use `bun run format` and `bun run format:check` instead.)

- [ ] **Step 6: Commit**

```bash
git add sdk/gui/internal/split-tree.ts sdk/gui/internal/split-tree.test.ts
git commit -m "feat(gui): pure split-tree core with a size policy

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Dock model on the split tree

**Files:**
- Modify: `sdk/gui/internal/dock-layout-model.ts`
- Test: `sdk/gui/internal/dock-layout-model.test.ts` (one new test; existing tests unchanged)

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces (used by Task 4):
  ```ts
  export type DockLeaf = DockTabs | DockCenter;
  export type DockSplit = SplitNode<DockLeaf>;
  export type DockTree = SplitTree<DockLeaf>;
  export type DockAxis = SplitAxis;
  export type DockSide = SplitSide;
  export type DockPath = SplitPath;
  export const DOCK_SIZE_POLICY: SplitSizePolicy<DockLeaf>; // { flexes: hasCenter, minPx: DOCK_MIN_PX, minWeight: 0.05 }
  ```
  Every other export keeps its current name and signature.

- [ ] **Step 1: Write the persisted-format guard test**

Append to `sdk/gui/internal/dock-layout-model.test.ts` (add `parse` and `serialize` to its import list if they are not already imported):

```ts
test("a layout persisted before the split-core extraction reads back unchanged", () => {
  // Captured from main's serialize() of Burst's default arrangement with one
  // panel pinned and one floating, so every field of the format is present.
  const stored =
    '{"version":1,"root":{"kind":"split","axis":"x","children":[{"kind":"center"},' +
    '{"kind":"tabs","panels":["props"],"active":"props"}],"sizes":[1,240]},' +
    '"hidden":[],"lastPosition":{"layers":{"kind":"beside","of":["props"],"side":"bottom","share":0.5}},' +
    '"autoHide":{"left":[],"right":["layers"],"top":[],"bottom":[]},"autoHideSize":{"layers":260},' +
    '"floating":[{"panel":"tools","x":40,"y":50,"width":240,"height":336}]}';
  const fallback = dockLayout(dockCenter());
  const value = parse(stored, fallback);
  expect(value).not.toBe(fallback);
  expect(serialize(value)).toBe(stored);
  expect(normalize(value)).toBe(value);
});
```

- [ ] **Step 2: Run the model tests before the change**

Run: `bun test sdk/gui/internal/dock-layout-model.test.ts`
Expected: PASS (the new test documents current behaviour; it must keep passing after the refactor). If the new test fails on the unmodified model, fix the `stored` string so it matches what the current `serialize` emits for that value (field order is `version, root, hidden, lastPosition, autoHide, autoHideSize, floating`), then continue.

- [ ] **Step 3: Rewire the model's split handling**

In `sdk/gui/internal/dock-layout-model.ts`:

1. Add the import after the header comment:

```ts
import {
  SPLIT_SIDES,
  findPath as splitFindPath,
  finitePositive,
  insertBeside as splitInsertBeside,
  nodeAt as splitNodeAt,
  normalizeSplit,
  replaceAt as splitReplaceAt,
  resizeAt,
  sameArray,
  sideAxis,
  type SplitAxis,
  type SplitNode,
  type SplitPath,
  type SplitSide,
  type SplitSizePolicy,
  type SplitTree,
} from "./split-tree.ts";
```

2. Replace the type block from `export type DockSide = …` through `export type DockTree = DockSplit | DockTabs | DockCenter;` with:

```ts
export type DockSide = SplitSide;
export type DockAxis = SplitAxis;

export const DOCK_SIDES: readonly DockSide[] = SPLIT_SIDES;
const SIDES = DOCK_SIDES;

export interface DockTabs {
  readonly kind: "tabs";
  readonly panels: readonly string[];
  readonly active: string;
}

export interface DockCenter {
  readonly kind: "center";
}

/** A dock tree's leaves; splits come from `split-tree.ts`. */
export type DockLeaf = DockTabs | DockCenter;
export type DockSplit = SplitNode<DockLeaf>;
export type DockTree = SplitTree<DockLeaf>;
```

3. Replace `export type DockPath = readonly number[];` with `export type DockPath = SplitPath;`.

4. Replace `const MIN_WEIGHT = 0.05;` with:

```ts
const MIN_WEIGHT = 0.05;

/** A split that holds the center sizes in pixels; any other split in weights. */
export const DOCK_SIZE_POLICY: SplitSizePolicy<DockLeaf> = {
  flexes: (node) => hasCenter(node),
  minPx: DOCK_MIN_PX,
  minWeight: MIN_WEIGHT,
};
```

(It must come after `DOCK_MIN_PX` is declared. `hasCenter` is a function declaration, so it is hoisted.)

5. Replace the bodies of `nodeAt` and the private `findPath` with delegations:

```ts
export function nodeAt(root: DockTree, path: DockPath): DockTree | null {
  return splitNodeAt<DockLeaf>(root, path);
}
```

```ts
function findPath(node: DockTree, match: (node: DockTree) => boolean): DockPath | null {
  return splitFindPath<DockLeaf>(node, match);
}
```

6. Delete the local `sameArray` and `finitePositive` functions (now imported).

7. In `normalizeTree`, replace everything from `const children: DockTree[] = [];` to the end of the function (the split branch) with:

```ts
  return normalizeSplit<DockLeaf>(
    node,
    node.children.map((child) => normalizeTree(child, seen, center)),
    DOCK_SIZE_POLICY,
  );
```

(`map` visits children in order, exactly as the old `forEach` did, so the shared `seen`/`center` bookkeeping is unchanged.)

8. Replace the private `replaceAt` with:

```ts
function replaceAt(root: DockTree, path: DockPath, next: DockTree | null): DockTree | null {
  return splitReplaceAt<DockLeaf>(root, path, next);
}
```

9. Delete the local `SIDE_AXIS` and `SIDE_BEFORE` constants. Replace the body of the private `insertBeside` with:

```ts
function insertBeside(
  root: DockTree,
  path: DockPath,
  side: DockSide,
  inserted: DockTree,
  size: { px?: number; share?: number },
): DockTree {
  const target = nodeAt(root, path);
  if (!target) return root;
  if (hasCenter(target)) {
    return splitInsertBeside<DockLeaf>(
      root,
      path,
      side,
      inserted,
      finitePositive(size.px, DOCK_DEFAULT_PX),
      1,
    );
  }
  const share = Math.min(0.9, Math.max(0.1, finitePositive(size.share, 0.5)));
  return splitInsertBeside<DockLeaf>(root, path, side, inserted, share, 1 - share);
}
```

10. In `dropRect`, replace both `SIDE_AXIS[target.zone]` and `SIDE_AXIS[target.side]` with `sideAxis(target.zone)` and `sideAxis(target.side)`.

11. Replace the body of `resizeSplit` with:

```ts
export function resizeSplit(
  value: DockLayoutValue,
  path: DockPath,
  sizes: readonly number[],
): DockLayoutValue {
  const root = resizeAt<DockLeaf>(value.root, path, sizes);
  if (root === value.root) return value;
  return normalize({ ...value, root });
}
```

12. Update the header comment's "Size units." paragraph to end with: "The rule lives in `split-tree.ts` as `DOCK_SIZE_POLICY`: the center flexes."

- [ ] **Step 4: Run the model tests**

Run: `bun test sdk/gui/internal/dock-layout-model.test.ts sdk/gui/internal/split-tree.test.ts`
Expected: PASS, every test, none modified except the one added in Step 1.

- [ ] **Step 5: Typecheck**

Run: `bun run typecheck`
Expected: exit 0. If TypeScript reports a narrowing error where dock code checks `node.kind === "split"` on a `DockTree`, it means `DockTree` did not flatten to a discriminated union — confirm `DockLeaf` is `DockTabs | DockCenter` and that no generic call site is missing its explicit `<DockLeaf>` type argument.

- [ ] **Step 6: Commit**

```bash
git add sdk/gui/internal/dock-layout-model.ts sdk/gui/internal/dock-layout-model.test.ts
git commit -m "refactor(gui): dock layout model on the shared split tree

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The retained split shell

**Files:**
- Create: `sdk/gui/internal/split-shell.ts`
- Test: `sdk/gui/internal/split-shell.test.ts`

**Interfaces:**
- Consumes: Task 1's `SplitNode`, `SplitTree`, `SplitLeaf`, `SplitAxis`, `SplitSizePolicy`, `isPixelSplit`; `createSplitDivider`/`SplitDivider` from `sdk/gui/internal/split-divider.ts`; `Box` from `./widgets/box.ts`; `Widget`, `accentColor`, `px` from `./widgets/widget.ts`.
- Produces (used by Task 4 and Phase 2):
  ```ts
  export interface SplitShell<L extends SplitLeaf> {
    readonly kind: "split";
    node: SplitNode<L>;
    readonly widget: Box;
    readonly slots: Box[];
    readonly dividers: SplitDivider[];
    sizes: number[];
  }
  export interface SplitShellOptions<L extends SplitLeaf> {
    readonly policy: SplitSizePolicy<L>;
    readonly label: string;
    minExtent(node: SplitTree<L>, axis: SplitAxis): number;
    onCommit(shell: SplitShell<L>): void;
  }
  export function createSplitShell<L>(node: SplitNode<L>, options: SplitShellOptions<L>, fill: (slot: Box, index: number) => void): SplitShell<L>;
  export function adoptSplitShell<L>(shell: SplitShell<L>, node: SplitNode<L>, children: readonly Widget[], policy: SplitSizePolicy<L>): boolean;
  export function applySplitSizes<L>(shell: SplitShell<L>, policy: SplitSizePolicy<L>): void;
  ```

- [ ] **Step 1: Write the failing tests**

Create `sdk/gui/internal/split-shell.test.ts`:

```ts
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import type { Rect, RenderResult, WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import {
  adoptSplitShell,
  createSplitShell,
  type SplitShell,
  type SplitShellOptions,
} from "./split-shell.ts";
import type { SplitNode, SplitSizePolicy, SplitTree } from "./split-tree.ts";
import { Box } from "./widgets/box.ts";

interface Leaf {
  readonly kind: "leaf";
  readonly id: string;
  readonly flex?: boolean;
}

const leaf = (id: string, flex = false): Leaf => ({ kind: "leaf", id, flex });
const split = (
  axis: "x" | "y",
  children: SplitTree<Leaf>[],
  sizes: number[],
): SplitNode<Leaf> => ({ kind: "split", axis, children, sizes });

function flexes(node: SplitTree<Leaf>): boolean {
  return node.kind === "split" ? node.children.some(flexes) : node.flex === true;
}
const WEIGHTS: SplitSizePolicy<Leaf> = { flexes: () => false, minPx: 80, minWeight: 0.05 };
const PIXELS: SplitSizePolicy<Leaf> = { flexes, minPx: 80, minWeight: 0.05 };

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function rect(left: number, top: number, width: number, height: number): RenderResult {
  const value: Rect = { left, top, width, height, right: left + width, bottom: top + height };
  return { type: "rect", rect: value };
}

function key(id: WidgetId, name: string): Extract<WidgetEvent, { type: "key" }> {
  return {
    type: "key",
    id,
    kind: "down",
    key: name,
    code: name,
    repeat: false,
    composing: false,
    modifiers,
  };
}

function drag(
  id: WidgetId,
  phase: "start" | "move" | "end" | "cancel",
  deltaX: number,
): Extract<WidgetEvent, { type: "drag" }> {
  return {
    type: "drag",
    id,
    phase,
    pointerId: 7,
    pointerType: "mouse",
    startX: 600,
    startY: 100,
    clientX: 600 + deltaX,
    clientY: 100,
    deltaX,
    deltaY: 0,
    stepX: deltaX,
    stepY: 0,
    bounds: { left: 596, top: 0, width: 9, height: 300, right: 605, bottom: 300 },
    modifiers,
  };
}

function separators(root: WidgetNode): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (node: WidgetNode) => {
    if (node.state.semantics.role === "separator") out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

function build(node: SplitNode<Leaf>, policy: SplitSizePolicy<Leaf>) {
  const commits: number[][] = [];
  const options: SplitShellOptions<Leaf> = {
    policy,
    label: "Resize groups",
    minExtent: () => 80,
    onCommit: (shell) => commits.push([...shell.sizes]),
  };
  const children = node.children.map(() => new Box());
  const shell = createSplitShell(node, options, (slot, index) => slot.child(children[index]!));
  return { shell, children, commits };
}

test("builds one slot per child with a divider between each pair", () => {
  const { shell, children } = build(split("x", [leaf("a"), leaf("b"), leaf("c")], [1, 1, 2]), WEIGHTS);
  expect(shell.slots.length).toBe(3);
  expect(shell.dividers.length).toBe(2);
  children.forEach((child, index) => expect(child.parent).toBe(shell.slots[index]));
  expect(shell.widget.childNodes.length).toBe(5); // slot, divider, slot, divider, slot
  const [first, second] = separators(shell.widget);
  expect(first!.state.semantics.label).toBe("Resize groups");
  expect(first!.state.semantics.orientation).toBe("vertical");
  expect(second).toBeDefined();
});

test("a pixel split announces the fixed child's size; a weight split its weight", () => {
  const pixel = build(split("x", [leaf("c", true), leaf("p")], [1, 200]), PIXELS);
  expect(separators(pixel.shell.widget)[0]!.state.semantics.valueNow).toBe(200);
  const weight = build(split("y", [leaf("a"), leaf("b")], [3, 1]), WEIGHTS);
  expect(separators(weight.shell.widget)[0]!.state.semantics.valueNow).toBe(3);
  expect(separators(weight.shell.widget)[0]!.state.semantics.orientation).toBe("horizontal");
});

test("a key step resizes the live slots and commits once", () => {
  const { shell, commits } = build(split("x", [leaf("a"), leaf("b")], [1, 1]), WEIGHTS);
  const renderer = new RecordingRenderer();
  shell.widget.mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 300), rect(400, 0, 400, 300));
  const divider = separators(shell.widget)[0]!;
  expect(renderer.emit(key(divider.id, "ArrowRight"))).toEqual({ type: "prevent-default" });
  expect(commits).toEqual([[1.02, 0.98]]);
  expect(shell.sizes).toEqual([1.02, 0.98]);
});

test("a key step never shrinks a child below its minimum extent", () => {
  const { shell, commits } = build(split("x", [leaf("a"), leaf("b")], [1, 1]), WEIGHTS);
  const renderer = new RecordingRenderer();
  shell.widget.mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 300), rect(400, 0, 400, 300));
  renderer.emit(key(separators(shell.widget)[0]!.id, "Home"));
  // 800px pair, 80px floor on the leading child: 80 / 800 of the 2 weight.
  expect(commits).toEqual([[0.2, 1.8]]);
});

test("a cancelled divider drag restores the starting sizes", () => {
  const { shell } = build(split("x", [leaf("c", true), leaf("p")], [1, 200]), PIXELS);
  const renderer = new RecordingRenderer();
  shell.widget.mount(renderer, "root");
  const handle = shell.dividers[0]!.handle;
  renderer.commandResults.push(rect(0, 0, 600, 300), rect(600, 0, 200, 300));
  renderer.emit(drag(handle.id, "start", 0));
  renderer.emit(drag(handle.id, "move", -50));
  expect(shell.sizes).toEqual([1, 250]);
  renderer.emit(drag(handle.id, "cancel", 0));
  expect(shell.sizes).toEqual([1, 200]);
});

test("adoptSplitShell reuses a shell whose slots hold the same children", () => {
  const node = split("x", [leaf("a"), leaf("b")], [1, 1]);
  const { shell, children } = build(node, WEIGHTS);
  const resized = split("x", node.children as SplitTree<Leaf>[], [2, 1]);
  expect(adoptSplitShell(shell, resized, children, WEIGHTS)).toBe(true);
  expect(shell.node).toBe(resized);
  expect(shell.sizes).toEqual([2, 1]);
  expect(separators(shell.widget)[0]!.state.semantics.valueNow).toBe(2);
});

test("adoptSplitShell refuses another axis, another count, or other children", () => {
  const node = split("x", [leaf("a"), leaf("b")], [1, 1]);
  const { shell, children } = build(node, WEIGHTS);
  const same = shell as SplitShell<Leaf>;
  expect(adoptSplitShell(same, split("y", [leaf("a"), leaf("b")], [1, 1]), children, WEIGHTS)).toBe(
    false,
  );
  expect(
    adoptSplitShell(same, split("x", [leaf("a"), leaf("b"), leaf("c")], [1, 1, 1]), [
      ...children,
      new Box(),
    ], WEIGHTS),
  ).toBe(false);
  expect(adoptSplitShell(same, node, [new Box(), new Box()], WEIGHTS)).toBe(false);
  expect(same.node).toBe(node);
});
```

The drag helper builds the renderer's `drag` event (`sdk/platform/renderer/types.ts`, the `type: "drag"` member) — the event `Widget.onDrag` turns into the divider's `DragSample`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test sdk/gui/internal/split-shell.test.ts`
Expected: FAIL — `Cannot find module './split-shell.ts'`.

- [ ] **Step 3: Implement**

Create `sdk/gui/internal/split-shell.ts`:

```ts
// The retained view of one split node: a row or column of slots with a
// draggable divider between each pair. Shared by DockLayout and the document
// grid. It owns live sizing — a divider drag moves the slots only, and the
// owner hears the settled sizes once, on release or a key step (`onCommit`)
// — under the tree's size policy (split-tree.ts). It knows nothing about what
// fills a slot: the owner places each child (`fill`), so it can move a
// retained widget in only once the new slot is live.

import { createSplitDivider, type SplitDivider } from "./split-divider.ts";
import {
  isPixelSplit,
  type SplitAxis,
  type SplitLeaf,
  type SplitNode,
  type SplitSizePolicy,
  type SplitTree,
} from "./split-tree.ts";
import { Box } from "./widgets/box.ts";
import { type Widget, accentColor, px } from "./widgets/widget.ts";

export interface SplitShell<L extends SplitLeaf> {
  readonly kind: "split";
  node: SplitNode<L>;
  readonly widget: Box;
  readonly slots: Box[];
  readonly dividers: SplitDivider[];
  /** The live sizes, ahead of the model during a divider drag. */
  sizes: number[];
}

export interface SplitShellOptions<L extends SplitLeaf> {
  readonly policy: SplitSizePolicy<L>;
  /** The separators' accessible name. */
  readonly label: string;
  /** The smallest extent `node` may take along `axis`, in pixels. */
  minExtent(node: SplitTree<L>, axis: SplitAxis): number;
  /** A divider drag or key step settled; `shell.sizes` holds the result. */
  onCommit(shell: SplitShell<L>): void;
}

/** Build the shell for `node`. `fill(slot, index)` places child `index` —
 *  directly, or later once the slot is live. */
export function createSplitShell<L extends SplitLeaf>(
  node: SplitNode<L>,
  options: SplitShellOptions<L>,
  fill: (slot: Box, index: number) => void,
): SplitShell<L> {
  const widget = new Box().grow().minW(0).minH(0);
  if (node.axis === "x") widget.flexRow().items("stretch");
  else widget.flexCol().items("stretch");
  const shell: SplitShell<L> = {
    kind: "split",
    node,
    widget,
    slots: [],
    dividers: [],
    sizes: [...node.sizes],
  };
  const parts: Widget[] = [];
  node.children.forEach((_child, index) => {
    const slot = new Box().flexCol().items("stretch").minW(0).minH(0);
    fill(slot, index);
    shell.slots.push(slot);
    if (index > 0) {
      const divider = buildDivider(shell, index - 1, options);
      shell.dividers.push(divider);
      parts.push(divider.handle);
    }
    parts.push(slot);
  });
  widget.children(parts);
  applySplitSizes(shell, options.policy);
  return shell;
}

/** Reuse a live shell for `node` when it has the same axis and its slots
 *  already hold `children` in order — an activated tab or a resize elsewhere
 *  kept the shape: take the node and its sizes in place. */
export function adoptSplitShell<L extends SplitLeaf>(
  shell: SplitShell<L>,
  node: SplitNode<L>,
  children: readonly Widget[],
  policy: SplitSizePolicy<L>,
): boolean {
  if (shell.node.axis !== node.axis || shell.slots.length !== children.length) return false;
  if (!shell.slots.every((slot, index) => children[index]!.parent === slot)) return false;
  shell.node = node;
  shell.sizes = [...node.sizes];
  applySplitSizes(shell, policy);
  return true;
}

/** Lay the slots out from `shell.sizes` and publish each divider's value. */
export function applySplitSizes<L extends SplitLeaf>(
  shell: SplitShell<L>,
  policy: SplitSizePolicy<L>,
): void {
  const node = shell.node;
  const pixel = isPixelSplit(node, policy);
  const total = shell.sizes.reduce((sum, size) => sum + size, 0) || 1;
  shell.slots.forEach((slot, index) => {
    const size = shell.sizes[index]!;
    if (pixel && policy.flexes(node.children[index]!)) {
      slot.layout({ grow: 1, shrink: 1, basis: px(0) });
    } else if (pixel) {
      slot.layout({
        grow: 0,
        shrink: 0,
        basis: px(size),
        ...(node.axis === "x" ? { width: px(size) } : { height: px(size) }),
      });
    } else {
      slot.layout({ grow: (size / total) * 100, shrink: 1, basis: px(0) });
    }
  });
  shell.dividers.forEach((divider, index) => {
    const before = node.children[index]!;
    const after = node.children[index + 1]!;
    // A pixel split stores the flexing child as the sentinel weight 1 and
    // every other child in pixels. When the flexing child sits before this
    // divider, the separator's position is the following fixed child's size.
    const now =
      pixel && policy.flexes(before) && !policy.flexes(after)
        ? shell.sizes[index + 1]!
        : shell.sizes[index]!;
    divider.value(Math.round(now), 0, undefined);
  });
}

/** Divider `index` sits between slots `index` and `index + 1`. A drag moves
 *  the live slots only; the owner hears about it once, on release. */
function buildDivider<L extends SplitLeaf>(
  shell: SplitShell<L>,
  index: number,
  options: SplitShellOptions<L>,
): SplitDivider {
  const { policy } = options;
  let startA = 0;
  let startB = 0;
  let startSizes: number[] = [];
  const extent = (slot: Box) => {
    const rect = slot.measure();
    return shell.node.axis === "x" ? rect.width : rect.height;
  };
  const begin = () => {
    startA = extent(shell.slots[index]!);
    startB = extent(shell.slots[index + 1]!);
    startSizes = [...shell.sizes];
  };
  const move = (delta: number) => {
    const node = shell.node;
    const a = node.children[index]!;
    const b = node.children[index + 1]!;
    const pair = startA + startB;
    if (pair <= 0) return;
    const minA = Math.min(options.minExtent(a, node.axis), pair / 2);
    const minB = Math.min(options.minExtent(b, node.axis), pair / 2);
    const nextA = Math.min(pair - minB, Math.max(minA, startA + delta));
    const nextB = pair - nextA;
    const sizes = [...startSizes];
    if (isPixelSplit(node, policy)) {
      if (!policy.flexes(a)) sizes[index] = Math.round(nextA);
      if (!policy.flexes(b)) sizes[index + 1] = Math.round(nextB);
    } else {
      const weight = startSizes[index]! + startSizes[index + 1]!;
      sizes[index] = (weight * nextA) / pair;
      sizes[index + 1] = (weight * nextB) / pair;
    }
    shell.sizes = sizes;
    applySplitSizes(shell, policy);
  };
  return createSplitDivider({
    axis: shell.node.axis,
    color: accentColor(0.3),
    hoverColor: accentColor(0.6),
    label: options.label,
    onDragStart: begin,
    onDragMove: move,
    onDragCancel: () => {
      shell.sizes = [...startSizes];
      applySplitSizes(shell, policy);
    },
    onKey: (key, big) => {
      begin();
      const stride = big ? 80 : 8;
      const split = shell.node;
      const before = split.children[index]!;
      const after = split.children[index + 1]!;
      // valueNow is the fixed child after a leading flexing child, while a
      // positive delta grows the leading child. Flip the key so ArrowRight/End
      // raise the announced size and ArrowLeft/Home lower it.
      const reportsFollowing =
        isPixelSplit(split, policy) && policy.flexes(before) && !policy.flexes(after);
      const step =
        key === "lower" ? -stride : key === "upper" ? stride : key === "home" ? -1e6 : 1e6;
      move(reportsFollowing ? -step : step);
    },
    onCommit: () => options.onCommit(shell),
  });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test sdk/gui/internal/split-shell.test.ts`
Expected: PASS. If the key-step expectations differ by floating-point rounding (e.g. `1.0200000000000002`), change those assertions to `toBeCloseTo` per element rather than altering the implementation — the arithmetic is copied verbatim from DockLayout and must not change.

- [ ] **Step 5: Typecheck, lint, format**

Run: `bun run typecheck && bunx oxlint --max-warnings 0 sdk/gui/internal/split-shell.ts sdk/gui/internal/split-shell.test.ts && bun run format:check`
Expected: exit 0 (run `bun run format` to fix drift).

- [ ] **Step 6: Commit**

```bash
git add sdk/gui/internal/split-shell.ts sdk/gui/internal/split-shell.test.ts
git commit -m "feat(gui): retained split shell shared by layout widgets

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: DockLayout renders splits through the shell

**Files:**
- Modify: `sdk/gui/internal/widgets/dock-layout.ts`

**Interfaces:**
- Consumes: Task 2's `DockLeaf`, `DOCK_SIZE_POLICY`; Task 3's `createSplitShell`, `adoptSplitShell`, `SplitShell`, `SplitShellOptions`.
- Produces: no new API. `DockLayout` behaves identically.

- [ ] **Step 1: Run the widget tests before the change (baseline)**

Run: `bun test sdk/gui/internal/widgets/dock-layout.test.ts sdk/gui/internal/widgets/dock-panel-frame.test.ts 2>/dev/null || bun test sdk/gui/internal/widgets/dock-layout.test.ts`
Expected: PASS. Record the pass count.

- [ ] **Step 2: Swap the imports**

In `sdk/gui/internal/widgets/dock-layout.ts`:
- In the `../dock-layout-model.ts` import list, remove `hasCenter` and `type DockSplit`, and add `DOCK_SIZE_POLICY` and `type DockLeaf`.
- Below the `../split-divider.ts` import, add:

```ts
import {
  adoptSplitShell,
  createSplitShell,
  type SplitShell as SplitShellOf,
  type SplitShellOptions,
} from "../split-shell.ts";
```

(`createSplitDivider` and `SplitDivider` stay imported: the auto-hide flyout divider still uses them.)

- [ ] **Step 3: Replace the local split shell type**

Replace the `interface SplitShell { … }` block (the one with `node: DockSplit`, `slots`, `dividers`, `sizes`) with:

```ts
type SplitShell = SplitShellOf<DockLeaf>;
```

- [ ] **Step 4: Add the shared shell options as a field**

Directly after `#floatDrag: FloatDragState | null = null;` add:

```ts
  /** How this layout's splits size, resize, and commit (split-shell.ts). A
   *  field initializer, so it exists before the constructor's first render. */
  readonly #splitShell: SplitShellOptions<DockLeaf> = {
    policy: DOCK_SIZE_POLICY,
    label: "Resize panels",
    minExtent: (node, axis) => this.#minExtent(node, axis),
    onCommit: (shell) => {
      const path = this.#pathOf(shell.node);
      if (path) this.#apply((value) => resizeSplit(value, path, shell.sizes));
    },
  };
```

- [ ] **Step 5: Use the shell in `#build`**

In `#build`, replace the split branch's reuse loop and fallback:

```ts
      for (const candidate of previous.values()) {
        if (candidate.kind !== "split" || claimed.has(candidate)) continue;
        if (candidate.node.axis !== node.axis || candidate.slots.length !== children.length)
          continue;
        if (!candidate.slots.every((slot, i) => children[i]!.widget.parent === slot)) continue;
        candidate.node = node;
        candidate.sizes = [...node.sizes];
        this.#applySizes(candidate, node);
        shell = candidate;
        break;
      }
      if (!shell) {
        shell = this.#buildSplit(node, children, moves, fresh);
        fresh.add(shell);
      }
```

with:

```ts
      const widgets = children.map((child) => child.widget);
      for (const candidate of previous.values()) {
        if (candidate.kind !== "split" || claimed.has(candidate)) continue;
        if (!adoptSplitShell(candidate, node, widgets, DOCK_SIZE_POLICY)) continue;
        shell = candidate;
        break;
      }
      if (!shell) {
        // A shell built this render has no state to lose; a retained one
        // moves only once its slot is live.
        shell = createSplitShell(node, this.#splitShell, (slot, index) => {
          const child = children[index]!;
          if (fresh.has(child)) slot.child(child.widget);
          else moves.push(() => slot.child(child.widget));
        });
        fresh.add(shell);
      }
```

- [ ] **Step 6: Delete the moved methods**

Delete `#buildSplit`, `#applySizes` and `#buildDivider` entirely. Keep `#minExtent` and `#pathOf` (the options use them). Then confirm nothing still references them:

Run: `grep -n "#buildSplit\|#applySizes\|#buildDivider\|hasCenter\|DockSplit" sdk/gui/internal/widgets/dock-layout.ts`
Expected: no output.

- [ ] **Step 7: Run the widget and model tests**

Run: `bun test sdk/gui/internal/widgets/dock-layout.test.ts sdk/gui/internal/dock-layout-model.test.ts sdk/gui/internal/split-tree.test.ts sdk/gui/internal/split-shell.test.ts`
Expected: PASS with the same dock-layout pass count as Step 1, no test modified.

- [ ] **Step 8: Run the other suites that render DockLayout**

Run: `grep -rl "DockLayout" apps sdk --include=*.test.ts | xargs bun test`
Expected: PASS (Burst and Wrench view tests among them). Do not run the whole repository suite.

- [ ] **Step 9: Gates**

Run: `bun run lint && bun run format:check && bun run typecheck`
Expected: all exit 0.

- [ ] **Step 10: Commit**

```bash
git add sdk/gui/internal/widgets/dock-layout.ts
git commit -m "refactor(gui): DockLayout renders splits through the shared split shell

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Visual and interaction parity in the browser

**Files:** none changed (verification only). Screenshots go to the scratchpad / `$TMPDIR`, never the repo.

- [ ] **Step 1: Reference and branch servers**

```bash
git worktree add /tmp/pc-ref origin/main
(cd /tmp/pc-ref && python3 dev-server.py 8701) &   # reference
python3 dev-server.py 8702 &                        # this branch
```

(Run unsandboxed if the sandbox blocks binding ports. Check `lsof -i :8701 -i :8702` first: a port another agent owns would serve the wrong tree.)

- [ ] **Step 2: Capture Burst on both revisions**

For each port P in 8701, 8702, using ONE agent-browser session at a time (close it before the next):

```bash
bunx agent-browser --args "--no-sandbox" open "http://localhost:P/?user=Eric&saver=0&welcome=0"
bunx agent-browser eval "(async () => { const a = await import('/sdk/system/apps.ts'); await a.openApp('burst'); })()"
bunx agent-browser screenshot "$TMPDIR/burst-P.png"
bunx agent-browser close
```

Then compare: `bun scripts/visual/png-diff.mjs "$TMPDIR/burst-8701.png" "$TMPDIR/burst-8702.png"` (or the script's documented invocation). Read both PNGs. Enumerate and check off: Tools panel at the left, the canvas center, Properties and Layers on the right in their split, both dividers present at the same positions.

- [ ] **Step 3: Exercise a divider and a re-dock on the branch**

On port 8702 with Burst open: drag the divider between the canvas and the right column 60px left (`bunx agent-browser drag` between two refs, or raw CDP pointer events per the agent-browser notes in memory), screenshot, reload, screenshot — the width must persist. Drag the Layers panel header onto the left outer guide; it must dock on the left with its content intact. Screenshot each state and read it.

- [ ] **Step 4: Capture Wrench on both revisions**

Repeat Step 2 with `openApp('wrench')` (and create/open a sample project if it opens to the New Project dialog). Check off: Toolbox, the document well in the center, Properties/Project Explorer columns, Output group at the bottom, all dividers.

- [ ] **Step 5: Upload screenshots**

Run: `scripts/screenshot-upload.sh "$TMPDIR"/burst-8701.png "$TMPDIR"/burst-8702.png "$TMPDIR"/wrench-8701.png "$TMPDIR"/wrench-8702.png`
Expected: one public URL per line. Keep them for the PR body. If credentials are missing, note it and rely on in-session screenshots.

- [ ] **Step 6: Clean up**

Stop both dev servers, `git worktree remove /tmp/pc-ref`.

---

### Task 6: Blog post, push, PR

**Files:**
- Create: `blog/2026-10-01-<slug>.md`

- [ ] **Step 1: Write the session's blog post**

Invoke the `session-blog-post` skill. The arc: researching DocumentTabs vs DockLayout, the design decisions (DocumentLayout over a per-group DocumentTabs frame, regions over compass, one pointer drag replacing HTML5 DnD, the `frontmostAt` seam, automatic pane handoff), the discovery that Wrench never restored open tabs, the `split-view.ts` name collision, and Phase 1's extraction behind a size policy. Do not quote Eric; narrate decisions in the narrator's voice. Do not touch `blog/README.md` or `blog/feed.xml`.

- [ ] **Step 2: Commit the post and the plan/spec updates**

```bash
git add blog/2026-10-01-<slug>.md docs/superpowers/specs/2026-10-01-document-layout-design.md docs/superpowers/plans/2026-10-01-document-layout-phase1-split-core.md
git commit -m "docs(blog): splitting document tabs, part one

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 3: Push and open the PR**

```bash
git push -u origin HEAD
gh pr create --title "refactor(gui): extract the split core from DockLayout (DocumentLayout phase 1)" --body "<body>"
```

The body: what moved and why (Phase 1 of the DocumentLayout spec, link the spec path), "no behaviour change" with the test evidence, and the screenshots as labelled links (`**Before (main):** [screenshot](<url>)` / `**After:** [screenshot](<url>)` per app — links, never `![]()`). End with:

```
🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

(Run `gh` unsandboxed if it hits the proxy-certificate error.)
