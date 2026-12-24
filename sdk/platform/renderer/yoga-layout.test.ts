import { describe, expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { YogaLayoutBox, resolveLayoutLength, type LayoutMetrics } from "./yoga-layout.ts";
import { resolveWidgetStyle } from "./widget-defaults.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Box } from "../../gui/internal/widgets/box.ts";

const metrics: LayoutMetrics = {
  viewportWidth: 800,
  viewportHeight: 600,
  containingWidth: 200,
  containingHeight: 300,
  fontSize: 20,
  characterWidth: 10,
  safeArea: { top: 4, right: 0, bottom: 8, left: 0 },
};
const px = (value: number) => ({ unit: "px", value }) as const;

describe("retained Yoga layout", () => {
  test("safe-area padding grows a mobile dialog row and updates with host insets", () => {
    const row = new YogaLayoutBox();
    const button = new YogaLayoutBox();
    try {
      row.update(
        { mode: "row", width: px(200), paddingTopSafeArea: 12, paddingBottomSafeArea: 12 },
        {},
        metrics,
      );
      button.update({ height: px(10) }, {}, metrics);
      row.children([button]);
      row.calculate();
      expect(row.bounds().height).toBe(46);
      expect(button.bounds().top).toBe(16);
      row.update(
        { mode: "row", width: px(200), paddingTopSafeArea: 12, paddingBottomSafeArea: 12 },
        {},
        { ...metrics, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } },
      );
      row.calculate();
      expect(row.bounds().height).toBe(34);
    } finally {
      row.dispose();
    }
  });

  test("absolute controls can reset the opposing inset to auto", () => {
    const root = new YogaLayoutBox();
    const child = new YogaLayoutBox();
    try {
      root.update({ width: px(420), height: px(280) }, {}, metrics);
      child.update(
        {
          position: "absolute",
          left: px(10),
          top: px(20),
          right: { unit: "auto" },
          bottom: { unit: "auto" },
          width: px(100),
          height: px(80),
        },
        {},
        metrics,
      );
      root.children([child]);
      root.calculate();
      expect(child.bounds()).toMatchObject({ left: 10, top: 20, width: 100, height: 80 });
    } finally {
      root.dispose();
    }
  });

  test("fill follows DOM percentage sizing along both flex axes", () => {
    for (const mode of ["row", "column"] as const) {
      const root = new YogaLayoutBox(),
        child = new YogaLayoutBox();
      try {
        root.update({ mode, width: px(480), height: px(379) }, {}, metrics);
        child.update({ width: { unit: "fill" }, height: { unit: "fill" } }, {}, metrics);
        root.children([child]);
        root.calculate();
        expect(child.bounds()).toMatchObject({ width: 480, height: 379 });
        root.update({ mode, width: px(640), height: px(200) }, {}, metrics);
        root.calculate();
        expect(child.bounds()).toMatchObject({ width: 640, height: 200 });
      } finally {
        root.dispose();
      }
    }
  });

  test("public grow composition distributes against the original flex totals", () => {
    const rootWidget = new Box().flexRow().w(540).h(30);
    const childWidgets = [60, 30, 30].map((minimum) =>
      new Box().grow().minW(minimum).maxW(180).h(30),
    );
    const root = new YogaLayoutBox();
    const children = childWidgets.map(() => new YogaLayoutBox());
    try {
      root.update(rootWidget.state.layout, rootWidget.state.paint, metrics);
      children.forEach((child, index) => {
        child.update(childWidgets[index].state.layout, childWidgets[index].state.paint, metrics);
      });
      root.children(children);
      root.calculate();
      expect(children.map((child) => child.bounds().width)).toEqual([180, 180, 180]);
      expect(children.map((child) => child.bounds().left)).toEqual([0, 180, 360]);
    } finally {
      root.dispose();
    }
  });

  test("preserves fractional intrinsic flex and grid geometry until rasterization", () => {
    const live = YogaLayoutBox.liveCount;
    const flex = new YogaLayoutBox();
    const measured = [30.099878, 36.119854, 24.079903].map(() => new YogaLayoutBox());
    const grid = new YogaLayoutBox();
    const cells = Array.from({ length: 4 }, () => new YogaLayoutBox());
    const mixedGrid = new YogaLayoutBox();
    const intrinsic = new YogaLayoutBox();
    const fractional = new YogaLayoutBox();
    try {
      flex.update({ mode: "row", width: px(330), gap: 2, paddingLeft: 6 }, {}, metrics);
      for (let index = 0; index < measured.length; index++) {
        measured[index].update(
          { paddingLeft: 14, paddingRight: 14 },
          {
            border: {
              width: 1,
              pattern: "solid",
              color: { rgb: [0, 0, 0], opacity: 1 },
            },
          },
          metrics,
        );
        const width = [30.099878, 36.119854, 24.079903][index];
        measured[index].measure(() => ({ width, height: 14 }));
      }
      flex.children(measured);
      flex.calculate();
      let left = 6;
      for (let index = 0; index < measured.length; index++) {
        const width =
          required([30.099878, 36.119854, 24.079903][index], "expected child width") + 30;
        const bounds = measured[index].bounds();
        expect(bounds.left).toBeCloseTo(left, 4);
        expect(bounds.width).toBeCloseTo(width, 4);
        expect(bounds.right).toBeCloseTo(left + width, 4);
        expect(bounds).toMatchObject({ top: 0, height: 16, bottom: 16 });
        left += width + 2;
      }

      grid.update({ mode: "grid", columns: 4, width: px(202), gap: 4 }, {}, metrics);
      for (const cell of cells) cell.update({ height: px(10) }, {}, metrics);
      grid.children(cells);
      grid.calculate();
      expect(cells.map((cell) => cell.bounds())).toEqual([
        { left: 0, top: 0, width: 47.5, height: 10, right: 47.5, bottom: 10 },
        { left: 51.5, top: 0, width: 47.5, height: 10, right: 99, bottom: 10 },
        { left: 103, top: 0, width: 47.5, height: 10, right: 150.5, bottom: 10 },
        { left: 154.5, top: 0, width: 47.5, height: 10, right: 202, bottom: 10 },
      ]);

      mixedGrid.update(
        {
          mode: "grid",
          width: px(202),
          gap: 4,
          columnTracks: [{ unit: "max-content" }, { unit: "fraction", value: 1 }],
        },
        {},
        metrics,
      );
      intrinsic.update({}, {}, metrics);
      intrinsic.measure(() => ({ width: 30.25, height: 10 }));
      fractional.update({ height: px(10) }, {}, metrics);
      mixedGrid.children([intrinsic, fractional]);
      mixedGrid.calculate();
      expect(intrinsic.bounds()).toEqual({
        left: 0,
        top: 0,
        width: 30.25,
        height: 10,
        right: 30.25,
        bottom: 10,
      });
      expect(fractional.bounds()).toEqual({
        left: 34.25,
        top: 0,
        width: 167.75,
        height: 10,
        right: 202,
        bottom: 10,
      });
    } finally {
      flex.dispose();
      grid.dispose();
      mixedGrid.dispose();
    }
    expect(YogaLayoutBox.liveCount).toBe(live);
  });

  test("real widget grid state lays out spans and resets them in place", () => {
    const grid = new Box().flow("grid").gridColumns(4).w(200).gap(4);
    const button = new Button("0").minW(0).h(36).colSpan(2);
    const root = new YogaLayoutBox();
    const children = Array.from({ length: 4 }, () => new YogaLayoutBox());
    const styles = resolveWidgetStyle(button.state.layout, button.state.paint);
    try {
      root.update(grid.state.layout, grid.state.paint, metrics);
      for (const child of children) child.update(styles.layout, styles.paint, metrics);
      root.children(children);
      root.calculate();
      expect(children.map((child) => child.bounds())).toEqual([
        { left: 0, top: 0, width: 98, height: 36, right: 98, bottom: 36 },
        { left: 102, top: 0, width: 98, height: 36, right: 200, bottom: 36 },
        { left: 0, top: 40, width: 98, height: 36, right: 98, bottom: 76 },
        { left: 102, top: 40, width: 98, height: 36, right: 200, bottom: 76 },
      ]);
      children[0].update({ ...styles.layout, columnSpan: undefined }, styles.paint, metrics);
      root.calculate();
      expect(children[0].bounds().width).toBe(47);
      expect(children[1].bounds().left).toBe(51);
      root.children([children[3], children[0], children[1], children[2]]);
      root.calculate();
      expect(children[3].bounds().top).toBe(0);
      expect(children[0].bounds().left).toBe(102);
    } finally {
      root.dispose();
    }
    expect(() => children[0].bounds()).toThrow("disposed");
    root.dispose();
  });

  test("explicit mixed tracks, row tracks and implicit rows update in place", () => {
    const grid = new Box()
      .flow("grid")
      .w(300)
      .gap(10)
      .gridTracks([px(60), { unit: "percent", value: 25 }, { unit: "fraction", value: 1 }])
      .gridRows([px(20), px(30)])
      .gridAutoRows(40);
    const root = new YogaLayoutBox();
    const children = Array.from({ length: 7 }, () => new YogaLayoutBox());
    const update = () => {
      root.update(grid.state.layout, grid.state.paint, metrics);
      root.calculate();
    };
    try {
      for (const child of children) child.update({}, {}, metrics);
      root.children(children);
      update();
      expect(children.slice(0, 3).map((child) => child.bounds().width)).toEqual([60, 75, 145]);
      expect(children[3].bounds()).toMatchObject({ top: 30, height: 30 });
      expect(children[6].bounds()).toMatchObject({ top: 70, height: 40 });
      expect(root.bounds().height).toBe(110);
      grid.w(400);
      update();
      expect(children.slice(0, 3).map((child) => child.bounds().width)).toEqual([60, 100, 220]);
      grid
        .gridTracks([
          { unit: "fraction", value: 1 },
          { unit: "fraction", value: 1 },
        ])
        .gridRows([])
        .gridAutoRows(25);
      update();
      expect(children[0].bounds()).toMatchObject({ width: 195, height: 25 });
      expect(children[6].bounds()).toMatchObject({ top: 105, height: 25 });
      expect(root.bounds().height).toBe(130);
    } finally {
      root.dispose();
    }
  });

  test("standalone fill and calc fill tracks share the grid content-box basis", () => {
    const values = [
      { unit: "fill" } as const,
      {
        unit: "calculation",
        left: { unit: "fill" },
        operator: "add",
        right: px(0),
      } as const,
    ];
    for (const value of values) {
      const fixed = new YogaLayoutBox();
      const fixedChildren = [new YogaLayoutBox(), new YogaLayoutBox()];
      const intrinsic = new YogaLayoutBox();
      const intrinsicChildren = [new YogaLayoutBox(), new YogaLayoutBox()];
      const outer = new YogaLayoutBox();
      const nested = new YogaLayoutBox();
      const nestedChildren = [new YogaLayoutBox(), new YogaLayoutBox()];
      try {
        fixed.update({ mode: "grid", width: px(100), columnTracks: [value, px(10)] }, {}, metrics);
        for (const child of fixedChildren) child.update({ height: px(10) }, {}, metrics);
        fixed.children(fixedChildren);
        fixed.calculate();
        expect(fixedChildren[1].bounds().left).toBe(100);

        intrinsic.update(
          {
            mode: "grid",
            width: { unit: "max-content" },
            columnTracks: [value, { unit: "max-content" }],
          },
          {},
          metrics,
        );
        intrinsicChildren[0].update({ width: px(20), height: px(10) }, {}, metrics);
        intrinsicChildren[1].update({ width: px(40), height: px(10) }, {}, metrics);
        intrinsic.children(intrinsicChildren);
        intrinsic.calculate();
        expect(intrinsic.bounds().width).toBe(60);
        expect(intrinsicChildren[1].bounds().left).toBe(60);

        outer.update({ width: px(200) }, {}, metrics);
        nested.update(
          {
            mode: "grid",
            width: { unit: "percent", value: 50 },
            columnTracks: [value, px(10)],
          },
          {},
          metrics,
        );
        for (const child of nestedChildren) child.update({ height: px(10) }, {}, metrics);
        nested.children(nestedChildren);
        outer.children([nested]);
        outer.calculate();
        expect(nested.bounds().width).toBe(100);
        expect(nestedChildren[1].bounds().left).toBe(100);
      } finally {
        fixed.dispose();
        intrinsic.dispose();
        outer.dispose();
      }
    }
  });

  test("clearing retained padding, width, and border removes old geometry", () => {
    const root = new YogaLayoutBox();
    const child = new YogaLayoutBox();
    try {
      root.update(
        { width: px(100), padding: { top: 8, right: 8, bottom: 8, left: 8 } },
        { border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 1 } } },
        metrics,
      );
      child.update({ height: px(20) }, {}, metrics);
      root.children([child]);
      root.calculate();
      expect(child.bounds().left).toBe(9);
      expect(child.bounds().width).toBe(82);
      expect(root.contentBounds(root.bounds())).toEqual(root.contentBounds());
      expect(root.contentBounds(root.bounds())).toMatchObject({
        left: 9,
        top: 9,
        width: 82,
        height: 20,
      });
      root.update({ width: px(120) }, {}, metrics);
      root.calculate();
      expect(child.bounds().left).toBe(0);
      expect(child.bounds().width).toBe(120);
      expect(root.contentBounds(root.bounds())).toMatchObject({
        left: 0,
        top: 0,
        width: 120,
        height: 20,
      });
    } finally {
      root.dispose();
    }
  });

  test("measured text dirties intrinsic grid rows after content changes", () => {
    const root = new YogaLayoutBox();
    const child = new YogaLayoutBox();
    let height = 20;
    try {
      root.update({ mode: "grid", columns: 1, width: px(100) }, {}, metrics);
      child.update({}, {}, metrics);
      child.measure(() => ({ width: 40, height }));
      root.children([child]);
      root.calculate();
      expect(root.bounds().height).toBe(20);
      height = 38;
      child.invalidateMeasurement();
      root.calculate();
      expect(root.bounds().height).toBe(38);
    } finally {
      root.dispose();
    }
  });

  test("moving a node between owners preserves it when the old owner is disposed", () => {
    const a = new YogaLayoutBox(),
      b = new YogaLayoutBox(),
      child = new YogaLayoutBox();
    a.children([child]);
    b.children([child]);
    a.dispose();
    b.update({ width: px(80) }, {}, metrics);
    child.update({ height: px(12) }, {}, metrics);
    b.calculate();
    expect(child.bounds().width).toBe(80);
    expect(() => {
      child.children([b]);
    }).toThrow("Cyclic");
    expect(() => {
      b.children([child, child]);
    }).toThrow("Duplicate");
    b.dispose();
  });

  test("column subgrid inherits gaps, updates, nests, reorders and resets", () => {
    const root = new YogaLayoutBox();
    const subgrid = new YogaLayoutBox();
    const nested = new YogaLayoutBox();
    const first = new YogaLayoutBox();
    const second = new YogaLayoutBox();
    try {
      root.update(
        { mode: "grid", width: px(210), columnTracks: [px(100), px(100)], columnGap: 10 },
        {},
        metrics,
      );
      subgrid.update({ mode: "grid", columnSubgrid: true, columnSpan: 2 }, {}, metrics);
      first.update({ height: px(20) }, {}, metrics);
      second.update({ height: px(20) }, {}, metrics);
      subgrid.children([first, second]);
      root.children([subgrid]);
      root.calculate();
      expect([first.bounds().width, second.bounds().left]).toEqual([100, 110]);

      subgrid.update(
        { mode: "grid", columnSubgrid: true, columnSpan: 2, columnGap: 0 },
        {},
        metrics,
      );
      root.calculate();
      expect([first.bounds().width, second.bounds().left]).toEqual([105, 105]);

      nested.update({ mode: "grid", columnSubgrid: true, columnSpan: 2 }, {}, metrics);
      nested.children([second, first]);
      subgrid.children([nested]);
      root.calculate();
      expect([second.bounds().left, first.bounds().left]).toEqual([0, 105]);

      subgrid.children([first]);
      root.calculate();
      expect(first.bounds().width).toBe(105);
      subgrid.update(
        { mode: "grid", columnSubgrid: false, columnSpan: 2, columnTracks: [px(40)] },
        {},
        metrics,
      );
      root.calculate();
      expect(first.bounds().width).toBe(40);
    } finally {
      root.dispose();
      nested.dispose();
    }
  });

  test("length calculations use explicit font, viewport, containing block and safe area metrics", () => {
    expect(
      resolveLayoutLength(
        {
          unit: "calculation",
          left: { unit: "percent", value: 100 },
          operator: "subtract",
          right: px(100),
        },
        metrics,
        "x",
      ),
    ).toBe(100);
    const smaller = (value: number) =>
      resolveLayoutLength(
        { unit: "calculation", left: px(value), operator: "min", right: px(100) },
        metrics,
        "x",
      );
    expect([smaller(40), smaller(140)]).toEqual([40, 100]);
    expect(resolveLayoutLength({ unit: "em", value: 2 }, metrics, "x")).toBe(40);
    expect(resolveLayoutLength({ unit: "character", value: 3 }, metrics, "x")).toBe(30);
    expect(resolveLayoutLength({ unit: "viewport-height", value: 50 }, metrics, "y")).toBe(300);
    expect(
      resolveLayoutLength({ unit: "environment", name: "safe-area-inset-bottom" }, metrics, "y"),
    ).toBe(8);
  });
  test("re-applying equal style leaves a measured leaf clean", () => {
    const root = new YogaLayoutBox(),
      leaf = new YogaLayoutBox();
    let measured = 0;
    try {
      root.update({ mode: "column" }, {}, metrics);
      leaf.update({ padding: { left: 2, right: 2, top: 0, bottom: 0 } }, {}, metrics);
      root.children([leaf]);
      leaf.measure(() => {
        measured++;
        return { width: 50, height: 10 };
      });
      root.calculate();
      const first = measured;
      // Equal values in fresh objects, and paint that differs only in colour.
      leaf.update(
        { padding: { left: 2, right: 2, top: 0, bottom: 0 } },
        { background: { token: "accent" } },
        { ...metrics },
      );
      root.calculate();
      expect(measured).toBe(first);
      // A border width is layout input and does apply.
      leaf.update(
        { padding: { left: 2, right: 2, top: 0, bottom: 0 } },
        { border: { width: 3, color: { token: "fg" } } },
        metrics,
      );
      root.calculate();
      expect(leaf.bounds().width).toBe(50 + 4 + 6);
    } finally {
      root.dispose();
    }
  });
});

test("content invalidation replaces the JS measurement memo at unchanged constraints", () => {
  const root = new YogaLayoutBox(),
    leaf = new YogaLayoutBox();
  let height = 10,
    calls = 0;
  try {
    root.update({ mode: "column", width: px(100), height: px(200) }, {}, metrics);
    leaf.update({}, {}, metrics);
    root.children([leaf]);
    leaf.measure(() => {
      calls++;
      return { width: 20, height };
    });
    root.calculate();
    expect(leaf.bounds().height).toBe(10);
    height = 30;
    leaf.invalidateMeasurement();
    root.calculate();
    expect(leaf.bounds().height).toBe(30);
    const after = calls;
    root.calculate();
    expect(calls).toBe(after);
  } finally {
    root.dispose();
  }
});

test("re-applying an unchanged style leaves the tree clean; a changed track list dirties it", () => {
  // Yoga's track-list setters mark a node dirty whatever they are given, so
  // a restyle that re-applied a box (a hover, after a containing-size change
  // the box does not read) once recalculated the whole tree (#2014).
  const at = (containingWidth: number): LayoutMetrics => ({ ...metrics, containingWidth });
  const layouts = [
    { width: { unit: "px" as const, value: 32 }, height: { unit: "px" as const, value: 32 } },
    {},
    { mode: "row" as const, wrap: true, grow: 1 },
    { mode: "grid" as const, columns: 3 },
  ];
  for (const layout of layouts) {
    const root = new YogaLayoutBox(),
      box = new YogaLayoutBox();
    try {
      root.children([box]);
      root.update(
        { width: { unit: "px", value: 300 }, height: { unit: "px", value: 300 } },
        {},
        at(640),
      );
      box.update(layout, {}, at(640));
      root.calculate();
      box.update(layout, { background: { token: "accent" } }, at(500));
      expect({ layout, dirty: root.dirty }).toEqual({ layout, dirty: false });
    } finally {
      root.children([]);
      box.dispose();
      root.dispose();
    }
  }
  const root = new YogaLayoutBox(),
    box = new YogaLayoutBox();
  try {
    root.children([box]);
    box.update({ mode: "grid", columns: 2 }, {}, metrics);
    root.calculate();
    box.update({ mode: "grid", columns: 3 }, {}, metrics);
    expect(root.dirty).toBe(true);
  } finally {
    root.children([]);
    box.dispose();
    root.dispose();
  }
});

test("content minima remeasure changed content, skip clean trees, and release probe nodes", () => {
  const live = YogaLayoutBox.liveCount;
  const root = new YogaLayoutBox();
  const child = new YogaLayoutBox();
  let caption = 80;
  let measured = 0;
  try {
    root.update({ mode: "row", width: px(20), height: px(10) }, {}, metrics);
    child.update(
      {
        grow: 1,
        basis: px(0),
        minWidth: { unit: "min-content" },
        minHeight: { unit: "min-content" },
      },
      {},
      metrics,
    );
    child.measure(
      () => ({ width: caption, height: 20 }),
      () => {
        measured++;
        return caption;
      },
    );
    root.children([child]);
    root.calculate();
    expect(child.bounds()).toMatchObject({ width: 80, height: 20 });
    expect(YogaLayoutBox.liveCount).toBe(live + 2);
    const before = measured;
    root.calculate();
    expect(measured).toBe(before);
    caption = 10;
    child.invalidateMeasurement();
    root.calculate();
    expect(child.bounds()).toMatchObject({ width: 20, height: 20 });
    child.update({ grow: 1, basis: px(0), minWidth: px(0), minHeight: px(0) }, {}, metrics);
    root.calculate();
    expect(child.bounds()).toMatchObject({ width: 20, height: 10 });
    expect(YogaLayoutBox.liveCount).toBe(live + 2);
  } finally {
    root.dispose();
  }
  expect(YogaLayoutBox.liveCount).toBe(live);
});

test("a content minimum includes borders once with content-box sizing", () => {
  const root = new YogaLayoutBox();
  const child = new YogaLayoutBox();
  try {
    root.update({ mode: "row", width: px(20), height: px(10) }, {}, metrics);
    child.update(
      {
        boxSizing: "content-box",
        grow: 1,
        basis: px(0),
        padding: { top: 3, bottom: 3, left: 3, right: 3 },
        minWidth: { unit: "min-content" },
        minHeight: { unit: "min-content" },
      },
      {
        border: { width: 1, pattern: "solid", color: { rgb: [0, 0, 0], opacity: 1 } },
      },
      metrics,
    );
    child.measure(
      () => ({ width: 40, height: 20 }),
      () => 40,
    );
    root.children([child]);
    root.calculate();
    expect(child.bounds()).toMatchObject({ width: 48, height: 28 });
  } finally {
    root.dispose();
  }
});

test("min-content column and row tracks size from intrinsic contributions and clean up probes", () => {
  const live = YogaLayoutBox.liveCount;
  const root = new YogaLayoutBox();
  const label = new YogaLayoutBox();
  const detail = new YogaLayoutBox();
  const span = new YogaLayoutBox();
  let labelMin = 40;
  let probes = 0;
  try {
    root.update(
      {
        mode: "grid",
        width: px(200),
        height: px(120),
        columnGap: 8,
        rowGap: 4,
        columnTracks: [{ unit: "min-content" }, { unit: "fraction", value: 1 }],
        rowTracks: [{ unit: "min-content" }, { unit: "min-content" }],
      },
      {},
      metrics,
    );
    label.update(
      { minWidth: px(0), minHeight: px(0), margin: { top: 0, right: 4, bottom: 0, left: 2 } },
      {},
      metrics,
    );
    label.measure(
      (width) => ({ width: 80, height: width !== undefined && width < 80 ? 36 : 18 }),
      () => {
        probes++;
        return labelMin;
      },
    );
    detail.update({ height: px(12) }, {}, metrics);
    span.update({ columnSpan: 2, height: px(14) }, {}, metrics);
    span.measure(
      () => ({ width: 140, height: 14 }),
      () => 140,
    );
    root.children([label, detail, span]);
    root.calculate();
    // Col 0 = labelMin(40) + margins(6) = 46; spanning across 1fr does not grow min-content col.
    expect(label.bounds()).toMatchObject({ left: 2, top: 0, width: 40, height: 36 });
    expect(detail.bounds()).toMatchObject({ left: 54, top: 0, width: 146, height: 12 });
    expect(span.bounds()).toMatchObject({ left: 0, top: 40, width: 200, height: 14 });
    expect(YogaLayoutBox.liveCount).toBe(live + 4);

    // Clean re-calculation and equal style re-application skip re-probing.
    const countAfterFirst = probes;
    root.update(
      {
        mode: "grid",
        width: px(200),
        height: px(120),
        columnGap: 8,
        rowGap: 4,
        columnTracks: [{ unit: "min-content" }, { unit: "fraction", value: 1 }],
        rowTracks: [{ unit: "min-content" }, { unit: "min-content" }],
      },
      {},
      metrics,
    );
    expect(root.dirty).toBe(false);
    root.calculate();
    expect(probes).toBe(countAfterFirst);

    // Updating measured content updates the min-content column and row height.
    labelMin = 90;
    label.invalidateMeasurement();
    root.calculate();
    expect(label.bounds()).toMatchObject({ left: 2, top: 0, width: 90, height: 18 });
    expect(detail.bounds()).toMatchObject({ left: 104, top: 0, width: 96, height: 12 });
    expect(span.bounds()).toMatchObject({ left: 0, top: 22, width: 200, height: 14 });

    // Spanning across two min-content columns distributes extra width evenly.
    root.update(
      {
        mode: "grid",
        width: px(200),
        columnGap: 10,
        columnTracks: [{ unit: "min-content" }, { unit: "min-content" }],
        rowTracks: [{ unit: "min-content" }, { unit: "min-content" }],
      },
      {},
      metrics,
    );
    labelMin = 20;
    label.update({ minWidth: px(0), minHeight: px(0) }, {}, metrics);
    label.invalidateMeasurement();
    detail.update({ width: px(30), height: px(20) }, {}, metrics);
    span.update({ columnSpan: 2, height: px(14) }, {}, metrics);
    root.calculate();
    // Base = 20 + 30 + gap(10) = 60; span needs 140 -> extra 80 split 40 each -> 60 and 70.
    // detail keeps its authored 30px width inside its 70px column track starting at x=70.
    expect(label.bounds()).toMatchObject({ left: 0, width: 60 });
    expect(detail.bounds()).toMatchObject({ left: 70, width: 30 });
    expect(span.bounds()).toMatchObject({ left: 0, width: 140 });
  } finally {
    root.dispose();
  }
  expect(YogaLayoutBox.liveCount).toBe(live);
});

test("stack layout acts as a relative positioning container for overlapping and in-flow children", () => {
  const outer = new YogaLayoutBox();
  const stack = new YogaLayoutBox();
  const back = new YogaLayoutBox();
  const front = new YogaLayoutBox();
  const positionedStack = new YogaLayoutBox();
  const overlay = new YogaLayoutBox();
  try {
    outer.update(
      {
        mode: "column",
        width: px(300),
        height: px(200),
        padding: { top: 20, right: 0, bottom: 0, left: 30 },
      },
      {},
      metrics,
    );
    stack.update(
      { mode: "stack", width: px(120), height: px(80) },
      { border: { width: 2, pattern: "solid", color: { rgb: [0, 0, 0], opacity: 1 } } },
      metrics,
    );
    back.update(
      { position: "absolute", inset: { top: 0, right: 0, bottom: 0, left: 0 } },
      {},
      metrics,
    );
    front.update(
      { position: "absolute", inset: { top: 4, right: 6, bottom: 4, left: 6 } },
      {},
      metrics,
    );
    stack.children([back, front]);

    positionedStack.update(
      {
        mode: "stack",
        position: "absolute",
        left: px(10),
        top: px(15),
        width: px(50),
        height: px(40),
      },
      {},
      metrics,
    );
    overlay.update(
      { position: "absolute", inset: { top: 0, right: 0, bottom: 0, left: 0 } },
      {},
      metrics,
    );
    positionedStack.children([overlay]);

    outer.children([stack, positionedStack]);
    outer.calculate();

    // Stack sits at (30, 20) inside outer; absolute children resolve against stack's padding box.
    expect(stack.bounds()).toMatchObject({ left: 30, top: 20, width: 120, height: 80 });
    expect(back.bounds()).toMatchObject({ left: 2, top: 2, width: 116, height: 76 });
    expect(front.bounds()).toMatchObject({ left: 8, top: 6, width: 104, height: 68 });
    // Explicit position:"absolute" on a stack keeps absolute placement and still anchors its children.
    expect(positionedStack.bounds()).toMatchObject({ left: 10, top: 15, width: 50, height: 40 });
    expect(overlay.bounds()).toMatchObject({ left: 0, top: 0, width: 50, height: 40 });
  } finally {
    outer.dispose();
  }
});
