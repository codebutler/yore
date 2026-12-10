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
  // A change is built at the next due update, and published only if it
  // differs.
  revision = "b";
  tree.update(2050);
  expect(builds).toBe(1);
  tree.update(2100);
  expect(builds).toBe(2);
  expect(published).toHaveLength(1);
  // A VoiceOver action rebuilds at once.
  tree.event(20, 1, 2);
  tree.update(2110);
  expect(builds).toBe(3);
  tree.dispose();
});
