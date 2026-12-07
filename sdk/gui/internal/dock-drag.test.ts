import { afterEach, expect, test } from "bun:test";
import { installWindowStack } from "../../platform/window-stack.ts";
import { dockDrag, type DockPeer } from "./dock-drag.ts";
import type { DockHitRects } from "./dock-layout-model.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function fakePeer(key: string, frameId: string, bounds: DockHitRects["bounds"]): DockPeer {
  return {
    key,
    window: () => null,
    frameId: () => frameId,
    bounds: () => bounds,
    measure: () => ({ bounds, center: bounds, groups: [] }),
    hasPanel: () => false,
    prepareRelease: () => null,
    closeForPeer: () => {},
    adoptPanel: () => false,
  };
}

test("dockDrag registers peers per environment and filters by key", () => {
  const envA = {};
  const envB = {};
  const coordA = dockDrag(envA);
  const coordB = dockDrag(envB);
  const a1 = fakePeer("burst.dock", "w1", { left: 0, top: 0, width: 400, height: 300 });
  const a2 = fakePeer("wrench.dock", "w2", { left: 0, top: 0, width: 400, height: 300 });
  const b1 = fakePeer("burst.dock", "w3", { left: 0, top: 0, width: 400, height: 300 });

  const off1 = coordA.register(a1);
  const off2 = coordA.register(a2);
  const off3 = coordB.register(b1);
  cleanups.push(off1, off2, off3);

  expect(coordA.peers("burst.dock")).toEqual([a1]);
  expect(coordA.peers("wrench.dock")).toEqual([a2]);
  expect(coordB.peers("burst.dock")).toEqual([b1]);

  off1();
  expect(coordA.peers("burst.dock")).toEqual([]);
});

test("peerAt picks the peer in the frontmost window containing the point, respecting excludeFrameId", () => {
  const env = {};
  const coord = dockDrag(env);
  const pA = fakePeer("burst.dock", "win-a", { left: 0, top: 0, width: 400, height: 300 });
  const pB = fakePeer("burst.dock", "win-b", { left: 300, top: 0, width: 400, height: 300 });
  const pOther = fakePeer("other.dock", "win-c", { left: 0, top: 0, width: 800, height: 600 });

  cleanups.push(coord.register(pA), coord.register(pB), coord.register(pOther));

  let front: string | null = "win-b";
  cleanups.push(
    installWindowStack((_x, _y, exclude) => (exclude === "float-a" ? front : "float-a")),
  );

  // Without excluding float-a, float-a is on top and matches no DockPeer.
  expect(coord.peerAt("burst.dock", 350, 100)).toBeNull();
  // Excluding float-a reveals win-b underneath.
  expect(coord.peerAt("burst.dock", 350, 100, "float-a")).toBe(pB);
  // Point outside win-b's bounds returns null even if win-b is frontmost.
  expect(coord.peerAt("burst.dock", 100, 100, "float-a")).toBeNull();

  // Different key in frontmost window returns null.
  front = "win-c";
  expect(coord.peerAt("burst.dock", 100, 100, "float-a")).toBeNull();

  // Bare desktop returns null.
  front = null;
  expect(coord.peerAt("burst.dock", 100, 100, "float-a")).toBeNull();
});
