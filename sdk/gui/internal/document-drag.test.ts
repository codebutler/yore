import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { installWindowStack } from "../../platform/window-stack.ts";
import { documentDrag, type LayoutPeer, type PaneHandoff } from "./document-drag.ts";
import { documentLayout, type DocRect } from "./document-layout-model.ts";
import { Box } from "./widgets/box.ts";

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function pane(): PaneHandoff {
  return { host: new Box(), content: null, dispose: null };
}

function peer(
  key: string,
  frame: string | null,
  bounds: DocRect,
  holding: Map<string, PaneHandoff> = new Map(),
): LayoutPeer & { adopted: string[] } {
  const adopted: string[] = [];
  return {
    key,
    adopted,
    window: () => null,
    frameId: () => frame,
    measure: () => [],
    bounds: () => bounds,
    holds: (tab) => holding.has(tab),
    release: (tab) => {
      const handoff = holding.get(tab) ?? null;
      holding.delete(tab);
      return handoff;
    },
    adopt: (tab) => adopted.push(tab),
    arrangement: () => documentLayout(),
  };
}

test("peers register by key and unregister", () => {
  const drag = documentDrag({});
  const a = peer("t", "fa", { left: 0, top: 0, width: 10, height: 10 });
  const off = drag.register(a);
  drag.register(peer("other", "fb", { left: 0, top: 0, width: 10, height: 10 }));
  expect(drag.peers("t")).toEqual([a]);
  off();
  expect(drag.peers("t")).toEqual([]);
});

test("peerAt is the same-key peer in the frontmost window, inside its bounds", () => {
  const drag = documentDrag({});
  const a = peer("t", "fa", { left: 0, top: 0, width: 400, height: 300 });
  const b = peer("t", "fb", { left: 500, top: 0, width: 400, height: 300 });
  drag.register(a);
  drag.register(b);
  let front: string | null = "fb";
  cleanups.push(installWindowStack(() => front));
  expect(drag.peerAt("t", 600, 100)).toBe(b);
  // The pointer is over window fb, but outside b's layout (its dock panels).
  expect(drag.peerAt("t", 950, 100)).toBeNull();
  // A's layout is under the point, but window fb is in front of it.
  expect(drag.peerAt("t", 100, 100)).toBeNull();
  front = "fa";
  expect(drag.peerAt("t", 100, 100)).toBe(a);
  front = null;
  expect(drag.peerAt("t", 100, 100)).toBeNull();
  expect(drag.peerAt("other", 600, 100)).toBeNull();
});

test("a parked pane is claimed within the microtask, never disposed", async () => {
  const drag = documentDrag({});
  const handoff = pane();
  const b = peer("t", "fb", { left: 0, top: 0, width: 1, height: 1 });
  drag.park("t", "x", handoff);
  expect(drag.claim("t", "x", b)).toBe(handoff);
  await Promise.resolve();
  await Promise.resolve();
  expect(handoff.host.lifecycle).not.toBe("disposed");
  expect(drag.claim("t", "x", b)).toBeNull();
});

test("an unclaimed parked pane is disposed after a microtask", async () => {
  const drag = documentDrag({});
  let disposedRoot = 0;
  const handoff: PaneHandoff = {
    host: new Box(),
    content: new Box(),
    dispose: () => disposedRoot++,
  };
  drag.park("t", "x", handoff);
  await Promise.resolve();
  await Promise.resolve();
  expect(handoff.host.lifecycle).toBe("disposed");
  expect(
    requiredFixtureValue(
      handoff.content,
      "an unclaimed parked pane is disposed after a microtask requires handoff.content",
    ).lifecycle,
  ).toBe("disposed");
  expect(disposedRoot).toBe(1);
});

test("with nothing parked, claim asks the peer still holding the tab to release it", () => {
  const drag = documentDrag({});
  const handoff = pane();
  const a = peer("t", "fa", { left: 0, top: 0, width: 1, height: 1 }, new Map([["x", handoff]]));
  const b = peer("t", "fb", { left: 0, top: 0, width: 1, height: 1 });
  drag.register(a);
  drag.register(b);
  expect(drag.claim("t", "x", b)).toBe(handoff);
  expect(a.holds("x")).toBe(false);
  expect(drag.claim("t", "y", b)).toBeNull();
});

test("an expected arrival is one-shot and belongs to one peer", () => {
  const drag = documentDrag({});
  const a = peer("t", "fa", { left: 0, top: 0, width: 1, height: 1 });
  const b = peer("t", "fb", { left: 0, top: 0, width: 1, height: 1 });
  drag.expectArrival("t", "x", b, { kind: "join", group: "g1" });
  expect(drag.takeArrival("t", "x", a)).toBeNull();
  expect(drag.takeArrival("t", "x", b)).toEqual({ kind: "join", group: "g1" });
  expect(drag.takeArrival("t", "x", b)).toBeNull();
});

test("one coordinator per owner", () => {
  const owner = {};
  expect(documentDrag(owner)).toBe(documentDrag(owner));
  expect(documentDrag(owner)).not.toBe(documentDrag({}));
  expect(documentDrag(null)).toBe(documentDrag(null));
});

test("changed(key) reaches that key's listeners until they unsubscribe", () => {
  const drag = documentDrag({});
  const heard: string[] = [];
  const off = drag.onChange("t", () => heard.push("t"));
  drag.onChange("other", () => heard.push("other"));
  drag.changed("t");
  expect(heard).toEqual(["t"]);
  off();
  drag.changed("t");
  expect(heard).toEqual(["t"]);
});
