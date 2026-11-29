import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../widget-kernel.ts";
import type { Rect, RenderResult, WidgetEvent, WidgetId } from "../../platform/renderer/types.ts";
import { adoptSplitShell, createSplitShell, type SplitShellOptions } from "./split-shell.ts";
import type { SplitNode, SplitSizePolicy, SplitTree } from "./split-tree.ts";
import { Box } from "./widgets/box.ts";

interface Leaf {
  readonly kind: "leaf";
  readonly id: string;
  readonly flex?: boolean;
}

const leaf = (id: string, flex = false): Leaf => ({ kind: "leaf", id, flex });
const split = (axis: "x" | "y", children: SplitTree<Leaf>[], sizes: number[]): SplitNode<Leaf> => ({
  kind: "split",
  axis,
  children,
  sizes,
});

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
    if (widgetKernel(node).state.semantics.role === "separator") out.push(node);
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
  const shell = createSplitShell(node, options, (slot, index) => slot.child(children[index]));
  return { shell, children, commits };
}

test("builds one slot per child with a divider between each pair", () => {
  const { shell, children } = build(
    split("x", [leaf("a"), leaf("b"), leaf("c")], [1, 1, 2]),
    WEIGHTS,
  );
  expect(shell.slots.length).toBe(3);
  expect(shell.dividers.length).toBe(2);
  children.forEach((child, index) => {
    expect(child.parent).toBe(shell.slots[index]);
  });
  expect(shell.widget.childNodes.length).toBe(5); // slot, divider, slot, divider, slot
  const [first, second] = separators(shell.widget);
  expect(widgetKernel(first).state.semantics.label).toBe("Resize groups");
  expect(widgetKernel(first).state.semantics.orientation).toBe("vertical");
  expect(second).toBeDefined();
});

test("a pixel split announces the fixed child's size; a weight split its weight", () => {
  const pixel = build(split("x", [leaf("c", true), leaf("p")], [1, 200]), PIXELS);
  expect(widgetKernel(separators(pixel.shell.widget)[0]).state.semantics.valueNow).toBe(200);
  const weight = build(split("y", [leaf("a"), leaf("b")], [3, 1]), WEIGHTS);
  expect(widgetKernel(separators(weight.shell.widget)[0]).state.semantics.valueNow).toBe(3);
  expect(widgetKernel(separators(weight.shell.widget)[0]).state.semantics.orientation).toBe(
    "horizontal",
  );
});

test("a key step resizes the live slots and commits once", () => {
  const { shell, commits } = build(split("x", [leaf("a"), leaf("b")], [1, 1]), WEIGHTS);
  const renderer = new RecordingRenderer();
  widgetKernel(shell.widget).mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 300), rect(400, 0, 400, 300));
  const divider = separators(shell.widget)[0];
  expect(renderer.emit(key(divider.id, "ArrowRight"))).toEqual({ type: "prevent-default" });
  expect(commits).toEqual([[1.02, 0.98]]);
  expect(shell.sizes).toEqual([1.02, 0.98]);
});

test("a key step never shrinks a child below its minimum extent", () => {
  const { shell, commits } = build(split("x", [leaf("a"), leaf("b")], [1, 1]), WEIGHTS);
  const renderer = new RecordingRenderer();
  widgetKernel(shell.widget).mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 300), rect(400, 0, 400, 300));
  renderer.emit(key(separators(shell.widget)[0].id, "Home"));
  // 800px pair, 80px floor on the leading child: 80 / 800 of the 2 weight.
  expect(commits).toEqual([[0.2, 1.8]]);
});

test("a cancelled divider drag restores the starting sizes", () => {
  const { shell } = build(split("x", [leaf("c", true), leaf("p")], [1, 200]), PIXELS);
  const renderer = new RecordingRenderer();
  widgetKernel(shell.widget).mount(renderer, "root");
  const handle = shell.dividers[0].handle;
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
  expect(widgetKernel(separators(shell.widget)[0]).state.semantics.valueNow).toBe(2);
});

test("adoptSplitShell refuses another axis, another count, or other children", () => {
  const node = split("x", [leaf("a"), leaf("b")], [1, 1]);
  const { shell, children } = build(node, WEIGHTS);
  const same = shell;
  expect(adoptSplitShell(same, split("y", [leaf("a"), leaf("b")], [1, 1]), children, WEIGHTS)).toBe(
    false,
  );
  expect(
    adoptSplitShell(
      same,
      split("x", [leaf("a"), leaf("b"), leaf("c")], [1, 1, 1]),
      [...children, new Box()],
      WEIGHTS,
    ),
  ).toBe(false);
  expect(adoptSplitShell(same, node, [new Box(), new Box()], WEIGHTS)).toBe(false);
  expect(same.node).toBe(node);
});
