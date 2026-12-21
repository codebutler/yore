import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  DOCK_CENTER,
  DOCK_DEFAULT_PX,
  DOCK_GUIDE_SIZE,
  DOCK_MIN_PX,
  activatePanel,
  anchorOf,
  autoHideExtent,
  autoHideSideOf,
  closePanel,
  describeDockLayout,
  dockCenter,
  dockLayout,
  dockPanel,
  dockSplit,
  dockTabs,
  dockFloating,
  dropRect,
  clampFloatRect,
  floatPanel,
  floatingOf,
  groupsIn,
  guidesAt,
  hitTest,
  isPanelOpen,
  isPanelVisible,
  moveFloating,
  nearestSide,
  nodeAt,
  normalize,
  panelsIn,
  parse,
  parseNamedLayouts,
  pathOfPanel,
  pinPanel,
  projectCompactAutoHide,
  reconcile,
  removePanel,
  reorderTab,
  resizeAutoHide,
  resizeSplit,
  serialize,
  serializeNamedLayouts,
  showPanel,
  unpinPanel,
  violations,
  type DockHitRects,
  type DockLayoutValue,
  type DockSide,
  type DockSplit,
  type DockTabs,
  type DropTarget,
} from "./dock-layout-model.ts";

/** Burst's shape: center | (props over layers). */
function burst(): DockLayoutValue {
  return dockLayout(
    dockSplit(
      "x",
      [dockCenter(), dockSplit("y", [dockTabs(["props"]), dockTabs(["layers"])], [1, 1])],
      [1, 200],
    ),
  );
}

function shape(value: DockLayoutValue): unknown {
  const walk = (node: DockLayoutValue["root"]): unknown =>
    node.kind === "center"
      ? "C"
      : node.kind === "tabs"
        ? node.panels.join("+")
        : { [node.axis]: node.children.map(walk) };
  return walk(value.root);
}

describe("normalize", () => {
  test("a well-formed layout is returned unchanged, by identity", () => {
    const value = burst();
    expect(normalize(value)).toBe(value);
    expect(violations(value)).toEqual([]);
  });

  test("collapses single-child splits and drops empty groups", () => {
    const value = dockLayout(
      dockSplit(
        "x",
        [dockCenter(), dockSplit("y", [dockTabs([]), dockTabs(["a"])], [1, 1])],
        [1, 1],
      ),
    );
    expect(shape(value)).toEqual({ x: ["C", "a"] });
    expect(violations(value)).toEqual([]);
  });

  test("merges same-axis nested weight splits proportionally into the slot", () => {
    const value = dockLayout(
      dockSplit(
        "x",
        [dockCenter(), dockSplit("x", [dockTabs(["a"]), dockTabs(["b"])], [1, 3])],
        [1, 400],
      ),
    );
    expect(shape(value)).toEqual({ x: ["C", "a", "b"] });
    expect((value.root as DockSplit).sizes).toEqual([1, 100, 300]);
  });

  test("guarantees exactly one center", () => {
    const none = dockLayout(dockTabs(["a"]));
    expect(violations(none)).toEqual([]);
    expect(shape(none)).toEqual({ x: ["C", "a"] });
    const two = dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["a"]), dockCenter()], [1, 9, 1]),
    );
    expect(shape(two)).toEqual({ x: ["C", "a"] });
  });

  test("de-duplicates panels and keeps hidden disjoint from the tree", () => {
    const value = dockLayout(
      dockSplit("x", [dockCenter(), dockTabs(["a", "a", "b"]), dockTabs(["b"])], [1, 100, 100]),
      ["a", "z", "z"],
    );
    expect(panelsIn(value.root)).toEqual(["a", "b"]);
    expect(value.hidden).toEqual(["z"]);
    expect(violations(value)).toEqual([]);
  });

  test("clamps pixel sizes to the minimum and repairs the active tab", () => {
    const value = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a", "b"], "gone")], [7, 3]));
    const root = value.root as DockSplit;
    expect(root.sizes).toEqual([1, DOCK_MIN_PX]);
    expect((root.children[1] as DockTabs).active).toBe("a");
  });
});

describe("dockPanel", () => {
  const sides: DockSide[] = ["left", "right", "top", "bottom"];

  test("outer edges wrap the whole layout", () => {
    const expected: Record<DockSide, unknown> = {
      left: { x: ["layers", "C", "props"] },
      right: { x: ["C", "props", "layers"] },
      top: { y: ["layers", { x: ["C", "props"] }] },
      bottom: { y: [{ x: ["C", "props"] }, "layers"] },
    };
    for (const side of sides) {
      const next = dockPanel(burst(), "layers", { kind: "edge", side });
      expect(shape(next)).toEqual(expected[side]);
      expect(violations(next)).toEqual([]);
    }
  });

  test("an edge panel next to the center is a pixel slot", () => {
    const next = dockPanel(burst(), "layers", { kind: "edge", side: "left" });
    expect((next.root as DockSplit).sizes).toEqual([DOCK_DEFAULT_PX, 1, 200]);
  });

  test("center edges dock adjacent to the well", () => {
    const expected: Record<DockSide, unknown> = {
      left: { x: ["layers", "C", "props"] },
      right: { x: ["C", "layers", "props"] },
      top: { x: [{ y: ["layers", "C"] }, "props"] },
      bottom: { x: [{ y: ["C", "layers"] }, "props"] },
    };
    for (const side of sides) {
      const next = dockPanel(burst(), "layers", { kind: "centerEdge", side });
      expect(shape(next)).toEqual(expected[side]);
      expect(violations(next)).toEqual([]);
    }
  });

  test("the five compass zones of a group", () => {
    const propsPath = requiredFixtureValue(
      pathOfPanel(burst().root, "props"),
      'the five compass zones of a group requires pathOfPanel(burst().root, "props")',
    );
    const expected: Record<DockSide | "center", unknown> = {
      center: { x: ["C", "props+layers"] },
      left: { x: ["C", "layers", "props"] },
      right: { x: ["C", "props", "layers"] },
      top: { x: ["C", { y: ["layers", "props"] }] },
      bottom: { x: ["C", { y: ["props", "layers"] }] },
    };
    for (const zone of [...sides, "center"] as const) {
      const next = dockPanel(burst(), "layers", { kind: "group", groupPath: propsPath, zone });
      expect(shape(next)).toEqual(expected[zone]);
      expect(violations(next)).toEqual([]);
    }
  });

  test("splitting a 200px rail horizontally halves the slot", () => {
    const propsPath = requiredFixtureValue(
      pathOfPanel(burst().root, "props"),
      'splitting a 200px rail horizontally halves the slot requires pathOfPanel(burst().root, "props")',
    );
    const next = dockPanel(burst(), "layers", {
      kind: "group",
      groupPath: propsPath,
      zone: "left",
    });
    expect((next.root as DockSplit).sizes).toEqual([1, 100, 100]);
  });

  test("tabbing activates the moved panel; dragging back out restores a split", () => {
    const propsPath = requiredFixtureValue(
      pathOfPanel(burst().root, "props"),
      'tabbing activates the moved panel; dragging back out restores a split requires pathOfPanel(burst().root, "props")',
    );
    const tabbed = dockPanel(burst(), "layers", {
      kind: "group",
      groupPath: propsPath,
      zone: "center",
    });
    const group = nodeAt(
      tabbed.root,
      requiredFixtureValue(
        pathOfPanel(tabbed.root, "layers"),
        'tabbing activates the moved panel; dragging back out restores a split requires pathOfPanel(tabbed.root, "layers")',
      ),
    ) as DockTabs;
    expect(group.active).toBe("layers");
    const back = dockPanel(tabbed, "layers", {
      kind: "group",
      groupPath: requiredFixtureValue(
        pathOfPanel(tabbed.root, "props"),
        'tabbing activates the moved panel; dragging back out restores a split requires pathOfPanel(tabbed.root, "props")',
      ),
      zone: "bottom",
    });
    expect(shape(back)).toEqual(shape(burst()));
  });

  test("dropping a lone panel on its own group is a no-op", () => {
    const value = burst();
    const path = requiredFixtureValue(
      pathOfPanel(value.root, "layers"),
      'dropping a lone panel on its own group is a no-op requires pathOfPanel(value.root, "layers")',
    );
    for (const zone of [...sides, "center"] as const) {
      expect(dockPanel(value, "layers", { kind: "group", groupPath: path, zone })).toBe(value);
    }
  });

  test("docking a hidden panel un-hides it", () => {
    const closed = closePanel(burst(), "layers");
    const next = dockPanel(closed, "layers", { kind: "edge", side: "bottom" });
    expect(next.hidden).toEqual([]);
    expect(next.lastPosition.layers).toBeUndefined();
    expect(isPanelVisible(next, "layers")).toBe(true);
  });

  test("untouched subtrees keep their identity", () => {
    const value = dockLayout(
      dockSplit(
        "x",
        [
          dockSplit("y", [dockTabs(["a"]), dockTabs(["b"])], [1, 1]),
          dockCenter(),
          dockSplit("y", [dockTabs(["c"]), dockTabs(["d"])], [1, 1]),
        ],
        [150, 1, 200],
      ),
    );
    const left = (value.root as DockSplit).children[0];
    const next = dockPanel(value, "d", {
      kind: "group",
      groupPath: requiredFixtureValue(
        pathOfPanel(value.root, "c"),
        'untouched subtrees keep their identity requires pathOfPanel(value.root, "c")',
      ),
      zone: "center",
    });
    expect((next.root as DockSplit).children[0]).toBe(left);
  });
});

describe("close / show", () => {
  test("reopens beside its old neighbour at its old size", () => {
    const resized = resizeSplit(burst(), [1], [3, 1]);
    const closed = closePanel(resized, "props");
    expect(shape(closed)).toEqual({ x: ["C", "layers"] });
    expect(closed.hidden).toEqual(["props"]);
    const shown = showPanel(closed, "props");
    expect(shape(shown)).toEqual(shape(burst()));
    const rail = nodeAt(shown.root, [1]) as DockSplit;
    expect(rail.sizes[0] / rail.sizes[1]).toBeCloseTo(3);
    expect(shown.hidden).toEqual([]);
  });

  test("reopens into its old tab group at its old index", () => {
    const tabbed = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a", "b", "c"])], [1, 200]));
    const shown = showPanel(closePanel(tabbed, "b"), "b");
    expect((nodeAt(shown.root, [1]) as DockTabs).panels).toEqual(["a", "b", "c"]);
  });

  test("a whole tab group closed one by one: any member reopens where the group was", () => {
    const value = dockLayout(
      dockSplit("y", [dockCenter(), dockTabs(["out", "imm", "watch"])], [1, 200]),
    );
    const closed = ["out", "imm", "watch"].reduce((v, p) => closePanel(v, p), value);
    expect(shape(closed)).toBe("C");
    // "out" and "imm" were closed as tabs beside a mate that is now closed too.
    for (const first of ["out", "imm", "watch"]) {
      const shown = showPanel(closed, first);
      expect(shape(shown)).toEqual({ y: ["C", first] });
      expect((shown.root as DockSplit).sizes).toEqual([1, 200]);
      const next = showPanel(shown, first === "out" ? "imm" : "out");
      expect(panelsIn((next.root as DockSplit).children[1]).length).toBe(2);
    }
  });

  test("a pixel slot beside the center comes back at its width", () => {
    const value = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a"])], [1, 333]));
    const shown = showPanel(closePanel(value, "a"), "a");
    expect((shown.root as DockSplit).sizes).toEqual([1, 333]);
  });

  test("falls back to the default layout, then to the right edge", () => {
    const bare = dockLayout(dockCenter(), []);
    expect(shape(showPanel(bare, "layers", burst()))).toEqual({ x: ["C", "layers"] });
    expect(shape(showPanel(bare, "mystery"))).toEqual({ x: ["C", "mystery"] });
  });

  test("closing both panels and reopening in the other order still lands", () => {
    let value = closePanel(closePanel(burst(), "props"), "layers");
    expect(shape(value)).toBe("C");
    value = showPanel(showPanel(value, "props", burst()), "layers", burst());
    expect(violations(value)).toEqual([]);
    expect(panelsIn(value.root).sort()).toEqual(["layers", "props"]);
  });

  test("anchorOf names the neighbouring subtree's leaves", () => {
    expect(anchorOf(burst().root, "props")).toEqual({
      kind: "beside",
      of: ["layers"],
      side: "top",
      share: 0.5,
    });
    const value = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a"])], [1, 200]));
    expect(anchorOf(value.root, "a")).toEqual({
      kind: "beside",
      of: [DOCK_CENTER],
      side: "right",
      px: 200,
    });
  });
});

describe("activate / resize / reorder", () => {
  test("activatePanel", () => {
    const value = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a", "b"])], [1, 200]));
    expect(activatePanel(value, "a")).toBe(value);
    const next = activatePanel(value, "b");
    expect((nodeAt(next.root, [1]) as DockTabs).active).toBe("b");
    expect(activatePanel(value, "nope")).toBe(value);
  });

  test("resizeSplit clamps and rejects malformed sizes", () => {
    const value = burst();
    expect((resizeSplit(value, [], [1, 10]).root as DockSplit).sizes).toEqual([1, DOCK_MIN_PX]);
    expect(resizeSplit(value, [], [1])).toBe(value);
    expect(resizeSplit(value, [], [1, Number.NaN])).toBe(value);
    expect(resizeSplit(value, [0], [1, 1])).toBe(value);
  });

  test("resizeSplit leaves sibling subtrees alone", () => {
    const value = burst();
    const rail = (value.root as DockSplit).children[1];
    expect((resizeSplit(value, [], [1, 260]).root as DockSplit).children[1]).toBe(rail);
  });

  test("reorderTab", () => {
    const value = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["a", "b", "c"])], [1, 200]));
    const next = reorderTab(value, [1], "c", 0);
    expect((nodeAt(next.root, [1]) as DockTabs).panels).toEqual(["c", "a", "b"]);
    expect(reorderTab(value, [1], "a", 0)).toBe(value);
    expect(reorderTab(value, [1], "zzz", 0)).toBe(value);
  });
});

describe("reconcile", () => {
  test("drops unknown ids everywhere", () => {
    const value = closePanel(
      dockLayout(
        dockSplit(
          "x",
          [dockCenter(), dockTabs(["props", "old"]), dockTabs(["gone"])],
          [1, 200, 200],
        ),
      ),
      "gone",
    );
    const next = reconcile(value, ["props"], burst());
    expect(shape(next)).toEqual({ x: ["C", "props"] });
    expect(next.hidden).toEqual([]);
    expect(next.lastPosition).toEqual({});
  });

  test("places a newly registered panel where the default has it", () => {
    const old = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 240]));
    const next = reconcile(old, ["props", "layers"], burst());
    expect(shape(next)).toEqual(shape(burst()));
  });

  test("a panel the default closes arrives closed", () => {
    const fallback = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 200]), [
      "output",
    ]);
    const next = reconcile(fallback, ["props", "output", "extra"], fallback);
    expect(next.hidden).toEqual(["output"]);
    expect(isPanelVisible(next, "extra")).toBe(true);
  });

  test("a new panel the default closes reopens where the default would put it", () => {
    const persisted = dockLayout(dockSplit("x", [dockTabs(["props"]), dockCenter()], [200, 1]));
    const fallback = closePanel(
      dockLayout(
        dockSplit(
          "x",
          [dockTabs(["props"]), dockSplit("y", [dockCenter(), dockTabs(["output"])], [1, 170])],
          [200, 1],
        ),
      ),
      "output",
    );
    const next = reconcile(persisted, ["props", "output"], fallback);
    expect(next.hidden).toEqual(["output"]);
    const shown = showPanel(next, "output", fallback);
    expect(shape(shown)).toEqual({ x: ["props", { y: ["C", "output"] }] });
    expect(nearestSide(shown.root, "output")).toBe("bottom");
  });

  test("an already-reconciled layout is unchanged by identity", () => {
    const value = burst();
    expect(reconcile(value, ["props", "layers"], value)).toBe(value);
  });

  test("a new panel the default auto-hides is pinned, not docked", () => {
    const persisted = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props"])], [1, 240]));
    const fallback = pinPanel(
      dockLayout(
        dockSplit("x", [dockCenter(), dockTabs(["props"]), dockTabs(["output"])], [1, 220, 180]),
      ),
      "output",
      "left",
    );
    const next = reconcile(persisted, ["props", "output"], fallback);
    expect(shape(next)).toEqual({ x: ["C", "props"] });
    expect(next.autoHide.left).toEqual(["output"]);
    expect(isPanelVisible(next, "output")).toBe(false);
    expect(isPanelOpen(next, "output")).toBe(true);
    expect(next.autoHideSize.output).toBe(DOCK_DEFAULT_PX);
    expect(next.lastPosition.output).toEqual(fallback.lastPosition.output);
    expect(shape(unpinPanel(next, "output"))).toEqual(shape(unpinPanel(fallback, "output")));

    const sized = reconcile(
      persisted,
      ["props", "output"],
      resizeAutoHide(fallback, "output", 164),
    );
    expect(sized.autoHide.left).toEqual(["output"]);
    expect(sized.autoHideSize.output).toBe(164);

    const docked = dockLayout(dockSplit("x", [dockCenter(), dockTabs(["output"])], [1, 240]));
    const stays = reconcile(docked, ["output"], fallback);
    expect(isPanelVisible(stays, "output")).toBe(true);
    expect(autoHideSideOf(stays, "output")).toBeNull();

    const closed = closePanel(
      dockLayout(dockSplit("x", [dockCenter(), dockTabs(["props", "output"])], [1, 240])),
      "output",
    );
    const kept = reconcile(closed, ["props", "output"], fallback);
    expect(kept.hidden).toEqual(["output"]);
    expect(autoHideSideOf(kept, "output")).toBeNull();
  });
});

describe("auto-hide", () => {
  test("pinning moves a panel to the edge it sits nearest and remembers its slot", () => {
    const value = pinPanel(burst(), "layers");
    expect(shape(value)).toEqual({ x: ["C", "props"] });
    expect(value.autoHide.right).toEqual(["layers"]);
    expect(autoHideSideOf(value, "layers")).toBe("right");
    expect(isPanelVisible(value, "layers")).toBe(false);
    expect(isPanelOpen(value, "layers")).toBe(true);
    expect(value.lastPosition.layers).toEqual({
      kind: "beside",
      of: ["props"],
      side: "bottom",
      share: 0.5,
    });
    expect(violations(value)).toEqual([]);
  });

  test("nearestSide reads the split that separates a panel from the center", () => {
    const root = dockSplit(
      "x",
      [
        dockTabs(["a"]),
        dockSplit("y", [dockTabs(["t"]), dockCenter(), dockTabs(["b"])], [90, 1, 90]),
        dockSplit("y", [dockTabs(["r1"]), dockTabs(["r2"])], [1, 1]),
      ],
      [150, 1, 200],
    );
    expect(nearestSide(root, "a")).toBe("left");
    expect(nearestSide(root, "t")).toBe("top");
    expect(nearestSide(root, "b")).toBe("bottom");
    expect(nearestSide(root, "r2")).toBe("right");
    expect(nearestSide(root, "missing")).toBe("right");
  });

  test("an explicit side wins, and re-pinning moves between strips", () => {
    let value = pinPanel(burst(), "props", "left");
    expect(value.autoHide.left).toEqual(["props"]);
    value = pinPanel(value, "props", "bottom");
    expect(value.autoHide.left).toEqual([]);
    expect(value.autoHide.bottom).toEqual(["props"]);
    expect(pinPanel(value, "props")).toBe(value);
    expect(pinPanel(value, "nope")).toBe(value);
  });

  test("unpinning docks the panel back where it was", () => {
    const start = resizeSplit(burst(), [1], [1, 3]);
    const back = unpinPanel(pinPanel(start, "props"), "props");
    expect(shape(back)).toEqual(shape(start));
    const rail = nodeAt(back.root, [1]) as DockSplit;
    const [before, after] = rail.sizes;
    if (before === undefined || after === undefined) throw new Error("Expected a two-slot rail");
    expect(before / (before + after)).toBeCloseTo(0.25);
    expect(back.autoHide.right).toEqual([]);
    expect(back.lastPosition.props).toBeUndefined();
    expect(unpinPanel(start, "props")).toBe(start);
  });

  test("a pinned tab returns to its tab group", () => {
    const tabbed = dockPanel(burst(), "layers", {
      kind: "group",
      groupPath: [1, 0],
      zone: "center",
    });
    expect(shape(tabbed)).toEqual({ x: ["C", "props+layers"] });
    const pinned = pinPanel(tabbed, "props");
    expect(shape(pinned)).toEqual({ x: ["C", "layers"] });
    expect(shape(unpinPanel(pinned, "props"))).toEqual({ x: ["C", "props+layers"] });
  });

  test("pinning everything leaves the center alone; unpinning in any order lands", () => {
    let value = pinPanel(pinPanel(burst(), "props"), "layers");
    expect(shape(value)).toBe("C");
    expect(value.autoHide.right).toEqual(["props", "layers"]);
    // Reverse order restores exactly: each anchor's neighbour is back first.
    const reverse = unpinPanel(unpinPanel(value, "layers", burst()), "props", burst());
    expect(shape(reverse)).toEqual(shape(burst()));
    // Pin order: props's neighbour is still away, so it falls back to an edge.
    value = unpinPanel(unpinPanel(value, "props", burst()), "layers", burst());
    expect(panelsIn(value.root).sort()).toEqual(["layers", "props"]);
    expect(violations(value)).toEqual([]);
  });

  test("closing an auto-hidden panel keeps its docked anchor; show re-docks it", () => {
    const pinned = pinPanel(burst(), "layers");
    const closed = closePanel(pinned, "layers");
    expect(closed.autoHide.right).toEqual([]);
    expect(closed.hidden).toEqual(["layers"]);
    expect(isPanelOpen(closed, "layers")).toBe(false);
    expect(shape(showPanel(closed, "layers"))).toEqual(shape(burst()));
  });

  test("showing an auto-hidden panel changes nothing — it slides out instead", () => {
    const pinned = pinPanel(burst(), "layers");
    expect(showPanel(pinned, "layers")).toBe(pinned);
  });

  test("dragging an auto-hidden panel to a dock target takes it out of its strip", () => {
    const pinned = pinPanel(burst(), "layers");
    const docked = dockPanel(pinned, "layers", { kind: "edge", side: "left" });
    expect(shape(docked)).toEqual({ x: ["layers", "C", "props"] });
    expect(docked.autoHide.right).toEqual([]);
    expect(violations(docked)).toEqual([]);
  });

  test("the slide-out extent clamps, defaults, and outlives an unpin", () => {
    const pinned = pinPanel(burst(), "layers");
    expect(autoHideExtent(pinned, "layers")).toBe(DOCK_DEFAULT_PX);
    const sized = resizeAutoHide(pinned, "layers", 312.4);
    expect(autoHideExtent(sized, "layers")).toBe(312);
    expect(autoHideExtent(resizeAutoHide(sized, "layers", 3), "layers")).toBe(DOCK_MIN_PX);
    expect(resizeAutoHide(sized, "layers", Number.NaN)).toBe(sized);
    expect(resizeAutoHide(sized, "layers", 312)).toBe(sized);
    const again = pinPanel(unpinPanel(sized, "layers"), "layers");
    expect(autoHideExtent(again, "layers")).toBe(312);
  });

  test("normalize keeps strips disjoint from the tree, each other, and hidden", () => {
    const value = normalize({
      ...burst(),
      hidden: ["x", "y"],
      autoHide: { left: ["props", "x", "x"], right: ["x", "y"], top: [], bottom: [] },
    });
    expect(value.autoHide.left).toEqual(["x"]);
    expect(value.autoHide.right).toEqual(["y"]);
    expect(value.hidden).toEqual([]);
    expect(violations(value)).toEqual([]);
    const pinned = pinPanel(burst(), "props");
    expect(normalize(pinned)).toBe(pinned);
  });

  test("reconcile drops unknown auto-hidden panels and does not re-dock known ones", () => {
    const pinned = resizeAutoHide(
      pinPanel(pinPanel(burst(), "layers"), "props", "left"),
      "gone",
      300,
    );
    const stale = { ...pinned, autoHide: { ...pinned.autoHide, top: ["gone"] } };
    const value = reconcile(stale, ["props", "layers"], burst());
    expect(value.autoHide).toEqual({ left: ["props"], right: ["layers"], top: [], bottom: [] });
    expect(value.autoHideSize).toEqual({});
    expect(shape(value)).toBe("C");
  });
});

describe("floating", () => {
  const rect = { x: 400, y: 120, width: 220, height: 300 };

  test("floating a docked panel lifts it out and remembers its slot", () => {
    const value = floatPanel(burst(), "layers", rect);
    expect(shape(value)).toEqual({ x: ["C", "props"] });
    expect(value.floating).toEqual([{ panel: "layers", ...rect }]);
    expect(floatingOf(value, "layers")).toEqual({ panel: "layers", ...rect });
    expect(isPanelVisible(value, "layers")).toBe(false);
    expect(isPanelOpen(value, "layers")).toBe(true);
    expect(value.lastPosition.layers).toEqual({
      kind: "beside",
      of: ["props"],
      side: "bottom",
      share: 0.5,
    });
    expect(violations(value)).toEqual([]);
  });

  test("docking without a target returns it to where it floated from", () => {
    const start = resizeSplit(burst(), [1], [1, 3]);
    const back = dockFloating(floatPanel(start, "props", rect), "props");
    expect(shape(back)).toEqual(shape(start));
    const rail = nodeAt(back.root, [1]) as DockSplit;
    const [before, after] = rail.sizes;
    if (before === undefined || after === undefined) throw new Error("Expected a two-slot rail");
    expect(before / (before + after)).toBeCloseTo(0.25);
    expect(back.floating).toEqual([]);
    expect(back.lastPosition.props).toBeUndefined();
  });

  test("docking onto a compass target places it there", () => {
    const floated = floatPanel(burst(), "layers", rect);
    const docked = dockFloating(floated, "layers", { kind: "edge", side: "left" });
    expect(shape(docked)).toEqual({ x: ["layers", "C", "props"] });
    expect(docked.floating).toEqual([]);
    const tabbed = dockFloating(floated, "layers", {
      kind: "group",
      groupPath: [1],
      zone: "center",
    });
    expect(shape(tabbed)).toEqual({ x: ["C", "props+layers"] });
    expect(violations(tabbed)).toEqual([]);
  });

  test("a target that no longer exists falls back to the remembered slot", () => {
    const floated = floatPanel(burst(), "layers", rect);
    const docked = dockFloating(floated, "layers", {
      kind: "group",
      groupPath: [9, 9],
      zone: "left",
    });
    expect(shape(docked)).toEqual(shape(burst()));
  });

  test("moving a float keeps its order; re-floating brings it to the front", () => {
    let value = floatPanel(floatPanel(burst(), "props", rect), "layers", rect);
    value = moveFloating(value, "props", { x: 10.4, y: 20, width: 50, height: 400 });
    expect(value.floating.map((entry) => entry.panel)).toEqual(["props", "layers"]);
    expect(value.floating[0]).toEqual({
      panel: "props",
      x: 10,
      y: 20,
      width: DOCK_MIN_PX,
      height: 400,
    });
    expect(moveFloating(value, "props", value.floating[0])).toBe(value);
    expect(moveFloating(value, "nope", rect)).toBe(value);
    expect(moveFloating(value, "props", { ...rect, width: Number.NaN })).toBe(value);
    value = floatPanel(value, "props", rect);
    expect(value.floating.map((entry) => entry.panel)).toEqual(["layers", "props"]);
    expect(violations(value)).toEqual([]);
  });

  test("closing a float hides it; showing reopens it docked where it floated from", () => {
    const closed = closePanel(floatPanel(burst(), "layers", rect), "layers");
    expect(closed.floating).toEqual([]);
    expect(closed.hidden).toEqual(["layers"]);
    expect(isPanelOpen(closed, "layers")).toBe(false);
    expect(shape(showPanel(closed, "layers"))).toEqual(shape(burst()));
  });

  test("show leaves a float alone; pin and dockPanel take it out of floating", () => {
    const floated = floatPanel(burst(), "layers", rect);
    expect(showPanel(floated, "layers")).toBe(floated);
    const pinned = pinPanel(floated, "layers");
    expect(pinned.floating).toEqual([]);
    expect(pinned.autoHide.right).toEqual(["layers"]);
    expect(shape(unpinPanel(pinned, "layers"))).toEqual(shape(burst()));
    const redocked = dockPanel(floated, "layers", { kind: "edge", side: "bottom" });
    expect(redocked.floating).toEqual([]);
    expect(violations(redocked)).toEqual([]);
  });

  test("a closed or auto-hidden panel can float directly", () => {
    const fromHidden = floatPanel(closePanel(burst(), "props"), "props", rect);
    expect(fromHidden.hidden).toEqual([]);
    expect(fromHidden.floating.map((entry) => entry.panel)).toEqual(["props"]);
    expect(shape(dockFloating(fromHidden, "props"))).toEqual(shape(burst()));
    const fromStrip = floatPanel(pinPanel(burst(), "props"), "props", rect);
    expect(fromStrip.autoHide.right).toEqual([]);
    expect(shape(dockFloating(fromStrip, "props"))).toEqual(shape(burst()));
  });

  test("clampFloatRect keeps a titlebar inside the work area", () => {
    const area = { width: 800, height: 600 };
    const rect = { x: 4000, y: 3000, width: 220, height: 320 };
    expect(clampFloatRect(rect, area)).toEqual({ x: 768, y: 568, width: 220, height: 320 });
    expect(clampFloatRect({ x: -400, y: -80, width: 220, height: 320 }, area)).toEqual({
      x: 0,
      y: 0,
      width: 220,
      height: 320,
    });
    expect(clampFloatRect(rect, { width: 0, height: 0 })).toEqual(rect);
    expect(clampFloatRect({ ...rect, width: 0 }, area)).toEqual({ ...rect, width: 0 });
  });

  test("bad geometry and the center token are refused", () => {
    const value = burst();
    expect(floatPanel(value, "props", { ...rect, height: 0 })).toBe(value);
    expect(floatPanel(value, "props", { ...rect, x: Number.POSITIVE_INFINITY })).toBe(value);
    expect(floatPanel(value, DOCK_CENTER, rect)).toBe(value);
  });

  test("normalize resolves a float that is also docked, stripped, or hidden", () => {
    const value = normalize({
      ...burst(),
      hidden: ["x"],
      autoHide: { left: ["y"], right: [], top: [], bottom: [] },
      floating: [
        { panel: "props", ...rect },
        { panel: "y", ...rect },
        { panel: "x", ...rect },
        { panel: "x", ...rect },
      ],
    });
    expect(value.floating).toEqual([{ panel: "x", ...rect }]);
    expect(value.hidden).toEqual([]);
    expect(violations(value)).toEqual([]);
  });

  test("floats persist; old and malformed float entries read safely", () => {
    const value = floatPanel(burst(), "layers", rect);
    expect(parse(serialize(value), burst())).toEqual(value);
    // A D1 blob (no floating key) and a v1 blob load unchanged, float-free.
    const { floating: _f, ...d1 } = burst();
    expect(parse(JSON.stringify(d1), dockLayout(dockCenter()))).toEqual(burst());
    const messy = JSON.stringify({
      ...burst(),
      floating: [
        null,
        { panel: 3, x: 0, y: 0, width: 100, height: 100 },
        { panel: "a", x: "0", y: 0, width: 100, height: 100 },
        { panel: "b", x: 0, y: 0, width: -1, height: 100 },
        { panel: "c", x: 1, y: 2, width: 10, height: 100 },
      ],
    });
    expect(parse(messy, burst()).floating).toEqual([
      { panel: "c", x: 1, y: 2, width: DOCK_MIN_PX, height: 100 },
    ]);
    expect(parse(JSON.stringify({ ...burst(), floating: "x" }), burst()).floating).toEqual([]);
  });

  test("reconcile drops floats of unregistered panels and keeps registered ones", () => {
    const value = { ...floatPanel(burst(), "layers", rect) };
    const withGhost = { ...value, floating: [...value.floating, { panel: "gone", ...rect }] };
    const next = reconcile(withGhost, ["props", "layers"], burst());
    expect(next.floating).toEqual([{ panel: "layers", ...rect }]);
    expect(panelsIn(next.root)).toEqual(["props"]);
  });
});

describe("serialize / parse", () => {
  test("round-trips, including closed panels and their anchors", () => {
    const value = closePanel(resizeSplit(burst(), [], [1, 310]), "layers");
    expect(parse(serialize(value), burst())).toEqual(value);
  });

  test("anything unreadable yields the fallback and never throws", () => {
    const fallback = burst();
    const bad = [
      null,
      undefined,
      "",
      "{",
      "null",
      "[]",
      "42",
      JSON.stringify({ version: 2, root: { kind: "center" } }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1, root: { kind: "nope" } }),
      JSON.stringify({ version: 1, root: { kind: "tabs", panels: [1, 2] } }),
      JSON.stringify({ version: 1, root: { kind: "split", axis: "z", children: [], sizes: [] } }),
      JSON.stringify({
        version: 1,
        root: { kind: "split", axis: "x", children: [{ kind: "center" }], sizes: [1, 2] },
      }),
      JSON.stringify({
        version: 1,
        root: { kind: "split", axis: "x", children: [{ kind: "center" }], sizes: [-4] },
      }),
    ];
    for (const text of bad) expect(parse(text, fallback)).toBe(fallback);
  });

  test("a readable but sloppy blob is normalized", () => {
    const text = JSON.stringify({
      version: 1,
      root: { kind: "tabs", panels: ["a", "a"], active: "zzz" },
      hidden: ["a", 7, "b"],
      lastPosition: { b: { kind: "bogus" }, c: { kind: "tab", beside: "a", index: 0 } },
    });
    const value = parse(text, burst());
    expect(violations(value)).toEqual([]);
    expect(shape(value)).toEqual({ x: ["C", "a"] });
    expect(value.hidden).toEqual(["b"]);
    expect(Object.keys(value.lastPosition)).toEqual(["c"]);
  });

  test("auto-hidden panels and slide-out sizes round-trip", () => {
    const value = resizeAutoHide(pinPanel(burst(), "layers", "bottom"), "layers", 260);
    expect(parse(serialize(value), burst())).toEqual(value);
  });

  test("a layout saved before auto-hide existed loads unchanged", () => {
    // Exactly what the I6 build wrote: reserved empty strips, no autoHideSize.
    const v1 = {
      version: 1,
      root: {
        kind: "split",
        axis: "x",
        children: [
          { kind: "center" },
          {
            kind: "split",
            axis: "y",
            children: [
              { kind: "tabs", panels: ["props"], active: "props" },
              { kind: "tabs", panels: ["layers"], active: "layers" },
            ],
            sizes: [1, 2],
          },
        ],
        sizes: [1, 240],
      },
      hidden: [],
      lastPosition: {},
      autoHide: { left: [], right: [], top: [], bottom: [] },
      floating: [],
    };
    const value = parse(JSON.stringify(v1), burst());
    expect(value).toEqual({ ...v1, autoHideSize: {} } as unknown as DockLayoutValue);
    expect(violations(value)).toEqual([]);
    // And one with no reserved fields at all.
    const bare = { version: 1, root: v1.root, hidden: ["x"], lastPosition: {} };
    expect(parse(JSON.stringify(bare), burst()).hidden).toEqual(["x"]);
  });

  test("fields a later build adds are ignored, not fatal", () => {
    const original: unknown = JSON.parse(serialize(pinPanel(burst(), "layers")));
    if (!original || typeof original !== "object" || Array.isArray(original))
      throw new Error("serialized dock must be a record");
    const later = {
      ...original,
      namedLayouts: { debug: { root: { kind: "center" } } },
      autoHide: { left: [], right: ["layers"], top: [], bottom: [], corner: ["zzz"] },
    };
    const value = parse(JSON.stringify(later), burst());
    expect(value.autoHide.right).toEqual(["layers"]);
    expect(shape(value)).toEqual({ x: ["C", "props"] });
  });

  test("a deeply nested blob is rejected rather than overflowing", () => {
    let node: unknown = { kind: "center" };
    for (let i = 0; i < 200; i++)
      node = { kind: "split", axis: i % 2 ? "x" : "y", children: [node], sizes: [1] };
    expect(parse(JSON.stringify({ version: 1, root: node }), burst())).toEqual(burst());
  });

  test("named layouts round-trip and skip corrupt entries without throwing", () => {
    const compact = closePanel(burst(), "layers");
    const pinned = resizeAutoHide(pinPanel(burst(), "props", "left"), "props", 210);
    const saved = new Map<string, DockLayoutValue>([
      ["Compact", compact],
      ["Pinned", pinned],
    ]);
    const parsed = parseNamedLayouts(serializeNamedLayouts(saved));
    expect([...parsed.keys()]).toEqual(["Compact", "Pinned"]);
    expect(parsed.get("Compact")).toEqual(compact);
    expect(parsed.get("Pinned")).toEqual(pinned);

    // Corrupt / wrong-version / non-JSON input yields an empty map.
    expect(parseNamedLayouts(null).size).toBe(0);
    expect(parseNamedLayouts("{").size).toBe(0);
    expect(parseNamedLayouts(JSON.stringify({ version: 2, layouts: {} })).size).toBe(0);

    // Individual corrupt entries and blank names are dropped while valid ones survive.
    const mixed = JSON.stringify({
      version: 1,
      layouts: {
        "   ": compact,
        Broken: { version: 1, root: { kind: "bogus" } },
        Good: compact,
      },
    });
    const cleaned = parseNamedLayouts(mixed);
    expect([...cleaned.keys()]).toEqual(["Good"]);
    expect(cleaned.get("Good")).toEqual(compact);
  });

  test("removePanel strips a panel from every slot and preserves identity when absent", () => {
    const base = burst();
    expect(removePanel(base, "missing")).toBe(base);

    const dockedGone = removePanel(base, "layers");
    expect(isPanelOpen(dockedGone, "layers")).toBe(false);
    expect(dockedGone.hidden).not.toContain("layers");
    expect(violations(dockedGone)).toEqual([]);

    const pinnedGone = removePanel(
      resizeAutoHide(pinPanel(base, "layers", "right"), "layers", 240),
      "layers",
    );
    expect(autoHideSideOf(pinnedGone, "layers")).toBeNull();
    expect(pinnedGone.autoHideSize.layers).toBeUndefined();
    expect(pinnedGone.lastPosition.layers).toBeUndefined();
    expect(violations(pinnedGone)).toEqual([]);

    const floatedGone = removePanel(
      floatPanel(base, "layers", { x: 10, y: 20, width: 200, height: 300 }),
      "layers",
    );
    expect(floatingOf(floatedGone, "layers")).toBeNull();
    expect(floatedGone.lastPosition.layers).toBeUndefined();
    expect(violations(floatedGone)).toEqual([]);
  });
});

describe("hit testing", () => {
  const rects: DockHitRects = {
    bounds: { left: 0, top: 0, width: 800, height: 600 },
    center: { left: 0, top: 0, width: 600, height: 600 },
    groups: [
      { path: [1, 0], rect: { left: 600, top: 0, width: 200, height: 300 } },
      { path: [1, 1], rect: { left: 600, top: 300, width: 200, height: 300 } },
    ],
  };
  const step = DOCK_GUIDE_SIZE + 2;

  test("the five zones of a group's compass", () => {
    const [cx, cy] = [700, 150];
    const at = (dx: number, dy: number) => hitTest(rects, cx + dx, cy + dy);
    const group = (zone: DockSide | "center"): DropTarget => ({
      kind: "group",
      groupPath: [1, 0],
      zone,
    });
    expect(at(0, 0)).toEqual(group("center"));
    expect(at(-step, 0)).toEqual(group("left"));
    expect(at(step, 0)).toEqual(group("right"));
    expect(at(0, -step)).toEqual(group("top"));
    expect(at(0, step)).toEqual(group("bottom"));
    expect(at(-step, -step)).toBeNull();
    expect(hitTest(rects, 700, 450)).toEqual({ kind: "group", groupPath: [1, 1], zone: "center" });
  });

  test("the center well offers four edges and no tab zone", () => {
    expect(hitTest(rects, 300, 300)).toBeNull();
    expect(hitTest(rects, 300 - step, 300)).toEqual({ kind: "centerEdge", side: "left" });
    expect(hitTest(rects, 300 + step, 300)).toEqual({ kind: "centerEdge", side: "right" });
    expect(hitTest(rects, 300, 300 - step)).toEqual({ kind: "centerEdge", side: "top" });
    expect(hitTest(rects, 300, 300 + step)).toEqual({ kind: "centerEdge", side: "bottom" });
  });

  test("the four outer-edge guides", () => {
    expect(hitTest(rects, 20, 300)).toEqual({ kind: "edge", side: "left" });
    expect(hitTest(rects, 780, 300)).toEqual({ kind: "edge", side: "right" });
    expect(hitTest(rects, 400, 20)).toEqual({ kind: "edge", side: "top" });
    expect(hitTest(rects, 400, 580)).toEqual({ kind: "edge", side: "bottom" });
  });

  test("outside everything, and off any guide, is null", () => {
    expect(hitTest(rects, -50, -50)).toBeNull();
    expect(hitTest(rects, 100, 100)).toBeNull();
  });

  test("guidesAt lists edges always, and a compass only over a target", () => {
    expect(guidesAt(rects, -50, -50)).toHaveLength(4);
    expect(guidesAt(rects, 700, 150)).toHaveLength(9);
    expect(guidesAt(rects, 300, 300)).toHaveLength(8);
  });

  test("dropRect previews the area a drop would take", () => {
    expect(dropRect(rects, { kind: "edge", side: "left" })).toEqual({
      left: 0,
      top: 0,
      width: 200,
      height: 600,
    });
    expect(dropRect(rects, { kind: "edge", side: "bottom" })).toEqual({
      left: 0,
      top: 400,
      width: 800,
      height: 200,
    });
    expect(dropRect(rects, { kind: "centerEdge", side: "right" })).toEqual({
      left: 400,
      top: 0,
      width: 200,
      height: 600,
    });
    expect(dropRect(rects, { kind: "group", groupPath: [1, 0], zone: "center" })).toEqual(
      rects.groups[0].rect,
    );
    expect(dropRect(rects, { kind: "group", groupPath: [1, 0], zone: "top" })).toEqual({
      left: 600,
      top: 0,
      width: 200,
      height: 150,
    });
    expect(dropRect(rects, { kind: "group", groupPath: [9], zone: "top" })).toBeNull();
  });
});

describe("fuzz", () => {
  // Deterministic LCG so a failure reproduces.
  function rng(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  test("random operation sequences never violate the invariants", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const sides: DockSide[] = ["left", "right", "top", "bottom"];
    const fallback = dockLayout(
      dockSplit(
        "x",
        [
          dockTabs(["a", "b"]),
          dockCenter(),
          dockSplit("y", [dockTabs(["c"]), dockTabs(["d", "e"])], [2, 1]),
        ],
        [180, 1, 220],
      ),
      ["f"],
    );
    for (let seed = 1; seed <= 60; seed++) {
      const random = rng(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
      let value = fallback;
      for (let step = 0; step < 120; step++) {
        const panel = pick(ids);
        const op = Math.floor(random() * 14);
        if (op === 0) value = dockPanel(value, panel, { kind: "edge", side: pick(sides) });
        else if (op === 1)
          value = dockPanel(value, panel, { kind: "centerEdge", side: pick(sides) });
        else if (op === 2) {
          const groups = groupsIn(value.root);
          if (groups.length) {
            value = dockPanel(value, panel, {
              kind: "group",
              groupPath: pick(groups).path,
              zone: pick([...sides, "center"] as const),
            });
          }
        } else if (op === 3) value = closePanel(value, panel);
        else if (op === 4) value = showPanel(value, panel, fallback);
        else if (op === 5) value = activatePanel(value, panel);
        else if (op === 6) {
          const groups = groupsIn(value.root);
          if (groups.length) {
            const group = pick(groups);
            value = reorderTab(
              value,
              group.path,
              pick(group.group.panels),
              Math.floor(random() * 4),
            );
          }
        } else if (op === 8) {
          value = pinPanel(value, panel, random() < 0.5 ? undefined : pick(sides));
        } else if (op === 9) value = unpinPanel(value, panel, fallback);
        else if (op === 10) {
          value = resizeAutoHide(value, panel, random() * 600 - 50);
        } else if (op === 11) {
          value = floatPanel(value, panel, {
            x: random() * 1200 - 100,
            y: random() * 800 - 100,
            width: random() * 400 - 20,
            height: random() * 400 - 20,
          });
        } else if (op === 12) {
          const groups = groupsIn(value.root);
          const target: DropTarget | null =
            random() < 0.4
              ? null
              : groups.length && random() < 0.5
                ? {
                    kind: "group",
                    groupPath: pick(groups).path,
                    zone: pick([...sides, "center"] as const),
                  }
                : { kind: "edge", side: pick(sides) };
          value = dockFloating(value, panel, target, fallback);
        } else if (op === 13) {
          value = moveFloating(value, panel, {
            x: random() * 1000,
            y: random() * 700,
            width: random() * 500,
            height: random() * 500,
          });
        } else {
          const splits: number[][] = [];
          const walk = (node: DockLayoutValue["root"], path: number[]) => {
            if (node.kind !== "split") return;
            splits.push(path);
            node.children.forEach((child, i) => {
              walk(child, [...path, i]);
            });
          };
          walk(value.root, []);
          if (splits.length) {
            const path = pick(splits);
            const split = nodeAt(value.root, path) as DockSplit;
            value = resizeSplit(
              value,
              path,
              split.sizes.map(() => random() * 500 + 0.001),
            );
          }
        }
        const problems = violations(value);
        if (problems.length) {
          throw new Error(
            `seed ${String(seed)} step ${String(step)} op ${String(op)} ${panel}: ${problems.join("; ")}`,
          );
        }
        // Every id is in exactly one place, and nothing is invented.
        const placed = [
          ...panelsIn(value.root),
          ...value.hidden,
          ...sides.flatMap((side) => value.autoHide[side]),
          ...value.floating.map((entry) => entry.panel),
        ].sort();
        expect(placed).toEqual([...new Set(placed)]);
        // …and nothing is lost: every panel is docked, stripped, floating, or closed.
        expect(placed).toEqual([...ids].sort());
        // The value survives a persistence round trip unchanged.
        expect(parse(serialize(value), fallback)).toEqual(value);
      }
    }
  });
});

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

test("describeDockLayout counts where each panel is", () => {
  expect(describeDockLayout("")).toBe("(Default)");
  expect(describeDockLayout("not json")).toBe("(Unreadable)");
  expect(describeDockLayout(serialize(dockLayout(dockCenter())))).toBe("Center only");
  const value = closePanel(
    pinPanel(dockLayout(dockSplit("x", [dockTabs(["a", "b", "c"]), dockCenter()], [160, 1])), "b"),
    "c",
  );
  expect(describeDockLayout(serialize(value))).toBe("1 docked, 1 auto-hidden, 1 closed");
});

test("projectCompactAutoHide projects docked and floating panels to edge strips without mutating input", () => {
  const desktop = floatPanel(
    dockLayout(
      dockSplit(
        "x",
        [dockTabs(["places", "find"]), dockCenter(), dockTabs(["preview"])],
        [190, 1, 210],
      ),
    ),
    "find",
    { x: 40, y: 40, width: 220, height: 300 },
  );
  const before = serialize(desktop);
  const compact = projectCompactAutoHide(desktop);
  expect(serialize(desktop)).toBe(before);
  expect(compact.root).toEqual(dockCenter());
  expect(compact.floating).toEqual([]);
  expect(compact.autoHide.left).toEqual(["places"]);
  expect(compact.autoHide.right).toEqual(["preview", "find"]);
  expect(compact.autoHideSize.places).toBe(190);
  expect(compact.autoHideSize.preview).toBe(210);
  expect(compact.autoHideSize.find).toBe(220);
  const empty = dockLayout(dockCenter());
  expect(projectCompactAutoHide(empty)).toBe(empty);
});
