import { expect, test } from "bun:test";
import { createNativeAccessibilityTree } from "./accessibility-tree.ts";
import type { AccessibleNode } from "../renderer/accessible-tree.ts";
import type { WidgetId } from "../renderer/widget-id-contract.ts";

test("the tree is rebuilt only when its revision changes, so idle does no work", () => {
  let revision = "a";
  let builds = 0;
  const published: string[] = [];
  const tree = createNativeAccessibilityTree(
    {
      roots: () => {
        builds++;
        return [{ rootId: 1, role: "window", nodes: [] }];
      },
      revision: () => revision,
      frame: () => null,
      action: () => {},
    },
    {
      accessibilityTree: (json: string) => {
        published.push(json);
      },
      accessibilityTreeFrames: () => {},
      accessibilityWanted: () => 1,
    },
    { quietMs: 100 },
  );
  tree.update(0);
  expect(builds).toBe(1);
  expect(published).toHaveLength(1);
  // Unchanged: nothing is built, however often it is asked.
  for (let t = 100; t <= 2000; t += 100) tree.update(t);
  expect(builds).toBe(1);
  // A change is built once it has been still for the quiet period, and
  // published only if it differs.
  revision = "b";
  tree.update(2050);
  expect(builds).toBe(1);
  tree.update(2100);
  expect(builds).toBe(1);
  tree.update(2150);
  expect(builds).toBe(2);
  expect(published).toHaveLength(1);
  // A VoiceOver action rebuilds at once.
  tree.event(20, 1, 2);
  tree.update(2160);
  expect(builds).toBe(3);
  tree.dispose();
});

test("half a character and a place that is none do not spoil the tree", () => {
  const published: string[] = [];
  const node = (id: number, name: string): AccessibleNode => ({
    id: id as WidgetId,
    role: "button",
    name,
    children: [],
  });
  const tree = createNativeAccessibilityTree(
    {
      roots: () => [{ rootId: 1, role: "window", nodes: [node(2, "Mute\ud83d"), node(3, "😀")] }],
      revision: () => "a",
      frame: (_, widget) => ({ left: widget === 2 ? NaN : 1, top: 2, width: 3, height: 4 }),
      action: () => {},
    },
    {
      accessibilityTree: (json: string) => void published.push(json),
      accessibilityTreeFrames: () => {},
      accessibilityWanted: () => 1,
    },
  );
  tree.update(0);
  const [root] = JSON.parse(published[0] ?? "[]") as { nodes: Record<string, unknown>[] }[];
  expect(root?.nodes).toMatchObject([
    { id: 2, name: "Mute\ufffd" },
    { id: 3, name: "😀", frame: [1, 2, 3, 4] },
  ]);
  expect(root?.nodes[0]).not.toHaveProperty("frame");
  tree.dispose();
});

test("a tree that changes every frame is built once a second, then when it stops", () => {
  let revision = 0;
  let builds = 0;
  const tree = createNativeAccessibilityTree(
    {
      roots: () => {
        builds++;
        return [{ rootId: 1, role: "window", nodes: [] }];
      },
      revision: () => String(revision),
      frame: () => null,
      action: () => {},
    },
    {
      accessibilityTree: () => {},
      accessibilityTreeFrames: () => {},
      accessibilityWanted: () => 1,
    },
    { quietMs: 100, longestWaitMs: 1000 },
  );
  tree.update(0);
  expect(builds).toBe(1);
  // A scroll: a new revision every 8 ms for 2.5 s.
  let now = 0;
  for (; now < 2500; now += 8) {
    revision++;
    tree.update(now);
  }
  expect(builds).toBe(3);
  // It stops: one more, a quiet period later.
  tree.update(now + 50);
  expect(builds).toBe(3);
  tree.update(now + 100);
  expect(builds).toBe(4);
  tree.update(now + 300);
  expect(builds).toBe(4);
  tree.dispose();
});

test("each node carries its frame, so the native side answers without JavaScript", () => {
  const published: string[] = [];
  const node = (id: number, children: AccessibleNode[] = []): AccessibleNode => ({
    id: id as WidgetId,
    role: "button",
    name: String(id),
    children,
  });
  const tree = createNativeAccessibilityTree(
    {
      roots: () => [{ rootId: 1, role: "window", nodes: [node(10, [node(11), node(12)])] }],
      revision: () => "a",
      // 12 is not drawn: it gets no frame.
      frame: (_root, widget) =>
        widget === 12 ? null : { left: widget, top: 2 * widget, width: 30, height: 10 },
      action: () => {},
    },
    {
      accessibilityTree: (json: string) => {
        published.push(json);
      },
      accessibilityTreeFrames: () => {},
      accessibilityWanted: () => 1,
    },
  );
  tree.update(0);
  const [root] = JSON.parse(published[0] ?? "[]") as {
    nodes: { frame?: number[]; children: { frame?: number[] }[] }[];
  }[];
  const top = root?.nodes[0];
  expect(top?.frame).toEqual([10, 20, 30, 10]);
  expect(top?.children.map((child) => child.frame)).toEqual([[11, 22, 30, 10], undefined]);
  tree.dispose();
});
