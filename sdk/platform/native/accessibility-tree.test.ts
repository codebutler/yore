import { expect, test } from "bun:test";
import { createNativeAccessibilityTree } from "./accessibility-tree.ts";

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
    },
    100,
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
    { accessibilityTree: () => {}, accessibilityTreeFrames: () => {} },
    100,
    1000,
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
