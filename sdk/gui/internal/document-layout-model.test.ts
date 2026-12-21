import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  DOC_SPLIT_BAND,
  activateTab,
  documentLayout,
  effectiveTarget,
  fitWindowRect,
  findGroup,
  focusGroup,
  focusedGroup,
  groupOf,
  groupsIn,
  insertTab,
  moveTab,
  neighbourGroup,
  normalize,
  parseStoredLayout,
  previewRect,
  reconcile,
  regionAt,
  removeTab,
  resizeAt,
  serializeStoredLayout,
  splitTab,
  storedTabs,
  tabsIn,
  violations,
  type DocGroupRects,
  type DocTree,
  type DocumentLayoutValue,
} from "./document-layout-model.ts";

/** A compact picture of the grid: groups as "id:tab,tab*" (* marks active),
 *  splits as { x: [...] } / { y: [...] }. */
function shape(node: DocTree): unknown {
  if (node.kind === "split") return { [node.axis]: node.children.map(shape) };
  return `${node.id}:${node.tabs.map((t) => (t === node.active ? `${t}*` : t)).join(",")}`;
}

function ok(value: DocumentLayoutValue): DocumentLayoutValue {
  expect(violations(value)).toEqual([]);
  return value;
}

/** a,b in g1 | c in g2 (split right of g1), focus g2. */
function twoGroups(): DocumentLayoutValue {
  return ok(splitTab(documentLayout(["a", "b", "c"]), "c", "right"));
}

describe("construction and invariants", () => {
  test("a new layout is one focused group with the first tab active", () => {
    const v = ok(documentLayout(["a", "b"]));
    expect(shape(v.root)).toBe("g1:a*,b");
    expect(v.focusedGroup).toBe("g1");
  });

  test("an empty layout keeps one empty group", () => {
    const v = ok(documentLayout());
    expect(shape(v.root)).toBe("g1:");
    expect(focusedGroup(v).active).toBeNull();
  });

  test("normalize removes duplicates, empty groups and stale focus; keeps identity when clean", () => {
    const clean = documentLayout(["a"]);
    expect(normalize(clean)).toBe(clean);
    const messy: DocumentLayoutValue = {
      version: 1,
      focusedGroup: "g9",
      root: {
        kind: "split",
        axis: "x",
        sizes: [1, 1, 1],
        children: [
          { kind: "group", id: "g1", tabs: ["a", "b"], active: "z" },
          { kind: "group", id: "g2", tabs: [], active: null },
          { kind: "group", id: "g3", tabs: ["b", "c"], active: "b" },
        ],
      },
    };
    const v = ok(normalize(messy));
    expect(shape(v.root)).toEqual({ x: ["g1:a*,b", "g3:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("violations reports a duplicate tab and a bad focus", () => {
    const bad: DocumentLayoutValue = {
      version: 1,
      focusedGroup: "nope",
      root: {
        kind: "split",
        axis: "x",
        sizes: [1, 1],
        children: [
          { kind: "group", id: "g1", tabs: ["a"], active: "a" },
          { kind: "group", id: "g2", tabs: ["a"], active: "a" },
        ],
      },
    };
    expect(violations(bad)).toEqual([
      "tab a appears twice",
      "focused group nope is not in the tree",
    ]);
  });
});

describe("reconcile", () => {
  test("drops tabs the app no longer lists and appends new ones to the focused group", () => {
    const v = ok(reconcile(twoGroups(), ["a", "c", "d", "e"]));
    expect(shape(v.root)).toEqual({ x: ["g1:a*", "g2:c,d,e*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("an unchanged tab set returns the same value", () => {
    const v = twoGroups();
    expect(reconcile(v, ["c", "a", "b"])).toBe(v);
  });

  test("removing every tab of a group collapses it", () => {
    const v = ok(reconcile(twoGroups(), ["a", "b"]));
    expect(shape(v.root)).toBe("g1:a*,b");
    expect(v.focusedGroup).toBe("g1");
  });
});

describe("activation and focus", () => {
  test("activateTab activates in place and focuses that tab's group", () => {
    const v = ok(activateTab(twoGroups(), "b"));
    expect(shape(v.root)).toEqual({ x: ["g1:a,b*", "g2:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("activateTab of an unknown tab, and focusGroup of an unknown group, change nothing", () => {
    const v = twoGroups();
    expect(activateTab(v, "zz")).toBe(v);
    expect(focusGroup(v, "g7")).toBe(v);
  });

  test("lookups", () => {
    const v = twoGroups();
    expect(groupOf(v, "b")?.id).toBe("g1");
    expect(findGroup(v, "g2")?.tabs).toEqual(["c"]);
    expect(tabsIn(v)).toEqual(["a", "b", "c"]);
    expect(groupsIn(v.root).map((g) => g.id)).toEqual(["g1", "g2"]);
  });
});

describe("removeTab", () => {
  test("closing the active tab activates the next one in the same group", () => {
    let v = ok(activateTab(documentLayout(["a", "b", "c"]), "b"));
    v = ok(removeTab(v, "b"));
    expect(shape(v.root)).toBe("g1:a,c*");
    v = ok(removeTab(v, "c"));
    expect(shape(v.root)).toBe("g1:a*");
  });

  test("closing the last tab of the focused group moves focus to its neighbour", () => {
    const v = ok(removeTab(twoGroups(), "c"));
    expect(shape(v.root)).toBe("g1:a*,b");
    expect(v.focusedGroup).toBe("g1");
  });

  test("closing a tab in an unfocused group keeps focus where it is", () => {
    const v = ok(removeTab(twoGroups(), "a"));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", "g2:c*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("closing the very last tab leaves one empty group", () => {
    const v = ok(removeTab(documentLayout(["a"]), "a"));
    expect(shape(v.root)).toBe("g1:");
  });
});

describe("moveTab", () => {
  test("a strip drop in the same group reorders, counting the strip as displayed", () => {
    const base = documentLayout(["a", "b", "c"]);
    expect(shape(ok(moveTab(base, "a", { kind: "strip", group: "g1", index: 3 })).root)).toBe(
      "g1:b,c,a*",
    );
    expect(shape(ok(moveTab(base, "c", { kind: "strip", group: "g1", index: 0 })).root)).toBe(
      "g1:c*,a,b",
    );
    expect(shape(ok(moveTab(base, "a", { kind: "strip", group: "g1", index: 2 })).root)).toBe(
      "g1:b,a*,c",
    );
  });

  test("a strip drop into another group inserts there, activates and focuses it", () => {
    const v = ok(moveTab(twoGroups(), "a", { kind: "strip", group: "g2", index: 0 }));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", "g2:a*,c"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("a join appends; moving a group's last tab away collapses the group", () => {
    const v = ok(moveTab(twoGroups(), "c", { kind: "join", group: "g1" }));
    expect(shape(v.root)).toBe("g1:a,b,c*");
    expect(v.focusedGroup).toBe("g1");
  });

  test("a split puts the tab in a new group beside the target with equal weight", () => {
    const v = ok(moveTab(twoGroups(), "a", { kind: "split", group: "g2", side: "bottom" }));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", { y: ["g2:c*", "g3:a*"] }] });
    expect(v.focusedGroup).toBe("g3");
    const right = v.root.kind === "split" ? v.root.children[1] : null;
    expect(right?.kind === "split" ? right.sizes : null).toEqual([1, 1]);
  });

  test("a same-axis split merges into the parent split", () => {
    const v = ok(moveTab(twoGroups(), "b", { kind: "split", group: "g2", side: "right" }));
    expect(shape(v.root)).toEqual({ x: ["g1:a*", "g2:c*", "g3:b*"] });
  });

  test("splitting a tab off its own lone group is a no-op", () => {
    const v = twoGroups();
    expect(moveTab(v, "c", { kind: "split", group: "g2", side: "left" })).toBe(v);
  });

  test("insertTab places a tab the layout did not have", () => {
    const v = ok(insertTab(twoGroups(), "z", { kind: "strip", group: "g1", index: 1 }));
    expect(shape(v.root)).toEqual({ x: ["g1:a,z*,b", "g2:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("moving an unknown tab, or to an unknown group, changes nothing", () => {
    const v = twoGroups();
    expect(moveTab(v, "zz", { kind: "join", group: "g1" })).toBe(v);
    expect(moveTab(v, "a", { kind: "join", group: "g8" })).toBe(v);
  });
});

describe("splitTab and neighbours", () => {
  test("splitTab moves the tab into a new group on that side", () => {
    const v = ok(splitTab(documentLayout(["a", "b"]), "b", "top"));
    expect(shape(v.root)).toEqual({ y: ["g2:b*", "g1:a*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("splitTab of a group's only tab is a no-op", () => {
    const v = documentLayout(["a"]);
    expect(splitTab(v, "a", "right")).toBe(v);
  });

  test("neighbourGroup walks the tree by direction", () => {
    // g1 | (g2 over g3)
    const v = ok(moveTab(twoGroups(), "a", { kind: "split", group: "g2", side: "bottom" }));
    expect(neighbourGroup(v, "g1", "right")?.id).toBe("g2");
    expect(neighbourGroup(v, "g3", "left")?.id).toBe("g1");
    expect(neighbourGroup(v, "g3", "up")?.id).toBe("g2");
    expect(neighbourGroup(v, "g2", "down")?.id).toBe("g3");
    expect(neighbourGroup(v, "g1", "left")).toBeNull();
    expect(neighbourGroup(v, "g2", "up")).toBeNull();
  });

  test("resizeAt sets a split's weights and refuses bad input", () => {
    const v = twoGroups();
    const resized = ok(resizeAt(v, [], [3, 1]));
    expect(resized.root.kind === "split" ? resized.root.sizes : null).toEqual([3, 1]);
    expect(resizeAt(v, [], [1])).toBe(v);
  });
});

describe("regions", () => {
  // Two groups side by side, each 400×300 with a 24px strip on top.
  const rects: DocGroupRects[] = [
    {
      group: "g1",
      strip: { left: 0, top: 0, width: 400, height: 24 },
      pane: { left: 0, top: 24, width: 400, height: 276 },
      tabs: [
        { id: "a", rect: { left: 0, top: 0, width: 80, height: 24 } },
        { id: "b", rect: { left: 80, top: 0, width: 80, height: 24 } },
      ],
    },
    {
      group: "g2",
      strip: { left: 400, top: 0, width: 400, height: 24 },
      pane: { left: 400, top: 24, width: 400, height: 276 },
      tabs: [{ id: "c", rect: { left: 400, top: 0, width: 80, height: 24 } }],
    },
  ];

  test("a strip point inserts by tab halves; past the last tab appends", () => {
    expect(regionAt(rects, 30, 10)).toEqual({ kind: "strip", group: "g1", index: 0 });
    expect(regionAt(rects, 50, 10)).toEqual({ kind: "strip", group: "g1", index: 1 });
    expect(regionAt(rects, 150, 10)).toEqual({ kind: "strip", group: "g1", index: 2 });
    expect(regionAt(rects, 300, 10)).toEqual({ kind: "strip", group: "g1", index: 2 });
  });

  test("the outer band of a pane splits toward the nearest side; the middle joins", () => {
    expect(regionAt(rects, 20, 160)).toEqual({ kind: "split", group: "g1", side: "left" });
    expect(regionAt(rects, 790, 160)).toEqual({ kind: "split", group: "g2", side: "right" });
    expect(regionAt(rects, 600, 40)).toEqual({ kind: "split", group: "g2", side: "top" });
    expect(regionAt(rects, 600, 290)).toEqual({ kind: "split", group: "g2", side: "bottom" });
    expect(regionAt(rects, 600, 160)).toEqual({ kind: "join", group: "g2" });
    expect(DOC_SPLIT_BAND).toBe(0.3);
  });

  test("outside every group is no target", () => {
    expect(regionAt(rects, 900, 100)).toBeNull();
  });

  test("preview rects: half for a split, the pane for a join, a bar for a strip", () => {
    expect(previewRect(rects, { kind: "split", group: "g1", side: "left" })).toEqual({
      left: 0,
      top: 24,
      width: 200,
      height: 276,
    });
    expect(previewRect(rects, { kind: "split", group: "g2", side: "bottom" })).toEqual({
      left: 400,
      top: 162,
      width: 400,
      height: 138,
    });
    expect(previewRect(rects, { kind: "join", group: "g2" })).toEqual(rects[1].pane);
    expect(previewRect(rects, { kind: "strip", group: "g1", index: 1 })).toEqual({
      left: 79,
      top: 0,
      width: 2,
      height: 24,
    });
    expect(previewRect(rects, { kind: "strip", group: "g1", index: 2 })).toEqual({
      left: 159,
      top: 0,
      width: 2,
      height: 24,
    });
    expect(previewRect(rects, { kind: "join", group: "g9" })).toBeNull();
  });

  test("vertical strip regions insert by vertical halves and preview a horizontal bar", () => {
    const vertical: DocGroupRects[] = [
      {
        group: "g1",
        stripAxis: "y",
        strip: { left: 0, top: 0, width: 180, height: 300 },
        pane: { left: 180, top: 0, width: 420, height: 300 },
        tabs: [
          { id: "a", rect: { left: 0, top: 0, width: 180, height: 28 } },
          { id: "b", rect: { left: 0, top: 28, width: 180, height: 28 } },
        ],
      },
    ];
    expect(regionAt(vertical, 90, 10)).toEqual({ kind: "strip", group: "g1", index: 0 });
    expect(regionAt(vertical, 90, 20)).toEqual({ kind: "strip", group: "g1", index: 1 });
    expect(regionAt(vertical, 90, 50)).toEqual({ kind: "strip", group: "g1", index: 2 });
    expect(regionAt(vertical, 90, 200)).toEqual({ kind: "strip", group: "g1", index: 2 });
    expect(previewRect(vertical, { kind: "strip", group: "g1", index: 0 })).toEqual({
      left: 0,
      top: -1,
      width: 180,
      height: 2,
    });
    expect(previewRect(vertical, { kind: "strip", group: "g1", index: 1 })).toEqual({
      left: 0,
      top: 27,
      width: 180,
      height: 2,
    });
    expect(previewRect(vertical, { kind: "strip", group: "g1", index: 2 })).toEqual({
      left: 0,
      top: 55,
      width: 180,
      height: 2,
    });
  });
});

test("a collapsed group's weight goes to its adjacent sibling, not to every sibling", () => {
  const three: DocumentLayoutValue = {
    version: 1,
    focusedGroup: "g2",
    root: {
      kind: "split",
      axis: "x",
      sizes: [1, 1, 1],
      children: [
        { kind: "group", id: "g1", tabs: ["a"], active: "a" },
        { kind: "group", id: "g2", tabs: ["b"], active: "b" },
        { kind: "group", id: "g3", tabs: ["c"], active: "c" },
      ],
    },
  };
  const middle = ok(removeTab(three, "b"));
  expect(middle.root.kind === "split" ? middle.root.sizes : null).toEqual([2, 1]);
  const first = ok(removeTab(three, "a"));
  expect(first.root.kind === "split" ? first.root.sizes : null).toEqual([2, 1]);
});

test("a split of a tab off its own lone group is shown as a join", () => {
  const v = twoGroups();
  expect(effectiveTarget(v, "c", { kind: "split", group: "g2", side: "left" })).toEqual({
    kind: "join",
    group: "g2",
  });
  const keep = { kind: "split", group: "g1", side: "left" } as const;
  expect(effectiveTarget(v, "a", keep)).toBe(keep);
  expect(effectiveTarget(v, "c", keep)).toBe(keep);
});

test("a torn-off window's rect is pulled inside the screen when it fits", () => {
  const area = { width: 1280, height: 800 };
  expect(fitWindowRect({ x: 300, y: 560, width: 560, height: 360 }, area)).toEqual({
    x: 300,
    y: 440,
    width: 560,
    height: 360,
  });
  expect(fitWindowRect({ x: -50, y: -20, width: 560, height: 360 }, area)).toEqual({
    x: 0,
    y: 0,
    width: 560,
    height: 360,
  });
  // Larger than the screen: shrunk to it, at the origin.
  expect(fitWindowRect({ x: 900, y: 700, width: 2000, height: 1000 }, area)).toEqual({
    x: 0,
    y: 0,
    width: 1280,
    height: 800,
  });
  // No screen known: unchanged.
  const rect = { x: 5, y: 6, width: 7, height: 8 };
  expect(fitWindowRect(rect, { width: 0, height: 0 })).toBe(rect);
});

test("a torn-off window fits the desktop's work area, clear of a taskbar", () => {
  // A 1280×800 screen with a 28px taskbar along the bottom and a 40px strip on the left.
  const area = { left: 40, top: 0, width: 1240, height: 772 };
  expect(fitWindowRect({ x: 700, y: 600, width: 560, height: 360 }, area)).toEqual({
    x: 700,
    y: 412,
    width: 560,
    height: 360,
  });
  expect(fitWindowRect({ x: 0, y: 0, width: 560, height: 360 }, area)).toEqual({
    x: 40,
    y: 0,
    width: 560,
    height: 360,
  });
});

describe("stored layouts", () => {
  const split = splitTab(documentLayout(["a", "b", "c"]), "b", "right");
  const win = documentLayout(["d", "e"]);
  const stored = {
    version: 1 as const,
    main: split,
    windows: [{ rect: { x: 10, y: 20, width: 640, height: 480 }, value: win }],
  };

  test("round-trip a split main and an editor window", () => {
    const back = requiredFixtureValue(
      parseStoredLayout(serializeStoredLayout(stored)),
      "round-trip a split main and an editor window requires parseStoredLayout(serializeStoredLayout(stored))",
    );
    expect(shape(back.main.root)).toEqual(shape(split.root));
    expect(back.main.focusedGroup).toBe(split.focusedGroup);
    expect(back.windows).toHaveLength(1);
    expect(back.windows[0].rect).toEqual({ x: 10, y: 20, width: 640, height: 480 });
    expect(shape(back.windows[0].value.root)).toEqual(shape(win.root));
    ok(back.main);
    ok(back.windows[0].value);
  });

  test("unreadable text is nothing stored, never a throw", () => {
    for (const text of [null, undefined, "", "{", "[]", "42", JSON.stringify({ version: 2 })])
      expect(parseStoredLayout(text)).toBeNull();
    const bad = (root: unknown) =>
      JSON.stringify({ version: 1, main: { version: 1, root, focusedGroup: "g1" }, windows: [] });
    expect(parseStoredLayout(bad({ kind: "pane", id: "g1" }))).toBeNull();
    const group = { kind: "group", id: "g1", tabs: ["a"], active: "a" };
    const other = { kind: "group", id: "g2", tabs: ["b"], active: "b" };
    expect(
      parseStoredLayout(bad({ kind: "split", axis: "x", children: [group, other], sizes: [1] })),
    ).toBeNull();
    expect(
      parseStoredLayout(bad({ kind: "split", axis: "x", children: [group, other], sizes: [1, 0] })),
    ).toBeNull();
    expect(parseStoredLayout(bad({ kind: "group", id: "g1", tabs: [7], active: null }))).toBeNull();
  });

  test("a broken window is dropped and the rest kept", () => {
    const text = JSON.stringify({
      version: 1,
      main: split,
      windows: [
        { rect: { x: "oops", y: 0, width: 10, height: 10 }, value: win },
        { rect: { x: 0, y: 0, width: 10, height: 10 }, value: { version: 1, root: 5 } },
        { rect: { x: 1, y: 2, width: 300, height: 200 }, value: win },
        "not a window",
      ],
    });
    expect(
      requiredFixtureValue(
        parseStoredLayout(text),
        "a broken window is dropped and the rest kept requires parseStoredLayout(text)",
      ).windows.map((w) => w.rect.x),
    ).toEqual([1]);
  });

  test("a tab stored twice stays in the first place; an emptied window goes", () => {
    const text = serializeStoredLayout({
      version: 1,
      main: documentLayout(["a", "b"]),
      windows: [
        { rect: { x: 0, y: 0, width: 400, height: 300 }, value: documentLayout(["b"]) },
        { rect: { x: 5, y: 5, width: 400, height: 300 }, value: documentLayout(["b", "c"]) },
      ],
    });
    const back = requiredFixtureValue(
      parseStoredLayout(text),
      "a tab stored twice stays in the first place; an emptied window goes requires parseStoredLayout(text)",
    );
    expect(tabsIn(back.main)).toEqual(["a", "b"]);
    expect(back.windows).toHaveLength(1);
    expect(tabsIn(back.windows[0].value)).toEqual(["c"]);
    ok(back.windows[0].value);
  });

  test("storedTabs lists main's tabs, then each window's, once each", () => {
    expect(storedTabs(stored)).toEqual([...tabsIn(split), "d", "e"]);
  });
});
