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
