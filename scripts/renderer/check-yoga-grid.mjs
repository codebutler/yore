#!/usr/bin/env bun
/** @import * as YogaTypes from "../../vendor/yoga/yoga.mjs" */
// Run against a candidate source build before vendoring its generated binary.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (!process.argv[2])
  throw new Error("Usage: bun scripts/renderer/check-yoga-grid.mjs <Yoga entry>");
/** @param {unknown} value
 * @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null;
}

/** @type {unknown} */
const candidate = await import(pathToFileURL(resolve(process.argv[2])).href);
if (
  !isRecord(candidate) ||
  !isRecord(candidate.default) ||
  !isRecord(candidate.default.Node) ||
  typeof candidate.default.Node.create !== "function"
)
  throw new Error("Yoga candidate must export the maintained Node factory ABI");
const enumMembers = {
  Display: ["Grid"],
  GridTrackType: ["Calculated", "Fr", "MaxContent", "MinContent", "Minmax", "Points"],
  Gutter: ["All"],
  Direction: ["LTR"],
  FlexDirection: ["Column"],
  Align: ["End", "FlexEnd", "Start"],
  Justify: ["End", "FlexEnd", "Start"],
};
for (const [name, members] of Object.entries(enumMembers)) {
  const enumeration = candidate[name];
  if (!isRecord(enumeration) || members.some((member) => typeof enumeration[member] !== "number"))
    throw new Error(`Yoga candidate has incompatible ${name} enum exports`);
}
// This trusted executable candidate must implement the maintained Yoga ABI.
// Export checks do not prove method behavior: the layout assertions below do.
const loaded = /** @type {typeof YogaTypes} */ (candidate);
const {
  default: Yoga,
  Display,
  GridTrackType,
  Gutter,
  Direction,
  FlexDirection,
  Align,
  Justify,
} = loaded;
assert.equal(typeof document, "undefined");
assert.equal(typeof window, "undefined");
const root = Yoga.Node.create();
root.setFlexDirection(FlexDirection.Column);
root.setWidth(200);
const grid = Yoga.Node.create();
grid.setDisplay(Display.Grid);
grid.setGridTemplateColumns(
  Array.from({ length: 4 }, () => ({ type: GridTrackType.Fr, value: 1 })),
);
grid.setGap(Gutter.All, 4);
root.insertChild(grid, 0);
const nodes = Array.from({ length: 7 }, (_, i) => {
  const node = Yoga.Node.create();
  node.setHeight(20 + i);
  if (i === 3) node.setGridColumnEndSpan(2);
  grid.insertChild(node, i);
  return node;
});
const layout = () => {
  root.calculateLayout(undefined, undefined, Direction.LTR);
};
try {
  layout();
  assert.equal(nodes[0].getComputedWidth(), 47);
  assert.equal(nodes[3].getComputedWidth(), 98);
  assert.equal(nodes[3].getComputedLeft(), 0);
  assert.equal(nodes[3].getComputedTop(), 26);
  assert.equal(nodes[6].getComputedTop(), 55);
  assert.equal(root.getComputedHeight(), 81);
  root.setWidth(240);
  layout();
  assert.equal(nodes[0].getComputedWidth(), 57);
  assert.equal(nodes[3].getComputedWidth(), 118);
  nodes[0].setHeight(40);
  layout();
  assert.equal(nodes[3].getComputedTop(), 44);
  grid.removeChild(nodes[3]);
  grid.insertChild(nodes[3], 0);
  layout();
  assert.equal(nodes[3].getComputedTop(), 0);
  assert.equal(nodes[0].getComputedLeft(), 122);
  grid.setPadding(Yoga.EDGE_ALL, 8);
  layout();
  assert.equal(nodes[3].getComputedLeft(), 8);
  assert.equal(nodes[3].getComputedTop(), 8);
  assert.equal(nodes[3].getComputedWidth(), 110);
  console.log(
    JSON.stringify({
      grid: true,
      flexNesting: true,
      spanWrap: true,
      intrinsicRows: true,
      resize: true,
      reorder: true,
      padding: true,
    }),
  );
} finally {
  root.dispose();
  root.dispose(); // Owner teardown is idempotent.
}

// Fixed minima must not acquire an intrinsic content floor. Keep the automatic
// minimum case alongside it so this cannot pass by suppressing all contributions.
for (const fixedMinimum of [false, true]) {
  const owner = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setWidth(200);
  owner.setGridTemplateColumns(
    Array.from({ length: 2 }, () =>
      fixedMinimum
        ? {
            type: GridTrackType.Minmax,
            min: { type: GridTrackType.Points, value: 0 },
            max: { type: GridTrackType.Fr, value: 1 },
          }
        : { type: GridTrackType.Fr, value: 1 },
    ),
  );
  const content = Yoga.Node.create();
  content.setMeasureFunc(() => ({ width: 180, height: 20 }));
  const empty = Yoga.Node.create();
  owner.insertChild(content, 0);
  owner.insertChild(empty, 1);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(content.getComputedWidth(), fixedMinimum ? 100 : 180);
    assert.equal(empty.getComputedWidth(), fixedMinimum ? 100 : 20);
    owner.removeChild(content);
    owner.insertChild(content, 1);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(content.getComputedLeft(), fixedMinimum ? 100 : 20);
    assert.equal(empty.getComputedWidth(), fixedMinimum ? 100 : 20);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ fixedMinimumFlexTracks: true, autoMinimumFlexTracks: true }));

// CSS flex-end acts as end outside flex layout, including overflow alignment.
for (const size of [100, 30]) {
  for (const [align, justify] of [
    [Align.End, Justify.End],
    [Align.FlexEnd, Justify.FlexEnd],
  ]) {
    const owner = Yoga.Node.create();
    const child = Yoga.Node.create();
    owner.setDisplay(Display.Grid);
    owner.setWidth(size);
    owner.setHeight(size);
    owner.setGridTemplateColumns([{ type: GridTrackType.Points, value: 40 }]);
    owner.setGridTemplateRows([{ type: GridTrackType.Points, value: 40 }]);
    owner.setAlignContent(align);
    owner.setJustifyContent(justify);
    owner.setAlignItems(align);
    owner.setJustifyItems(justify);
    child.setWidth(20);
    child.setHeight(10);
    owner.insertChild(child, 0);
    try {
      owner.calculateLayout(undefined, undefined, Direction.LTR);
      assert.equal(child.getComputedLeft(), size - 20);
      assert.equal(child.getComputedTop(), size - 10);
      owner.setAlignItems(Align.Start);
      owner.setJustifyItems(Justify.Start);
      child.setAlignSelf(align);
      child.setJustifySelf(justify);
      owner.calculateLayout(undefined, undefined, Direction.LTR);
      assert.equal(child.getComputedLeft(), size - 20);
      assert.equal(child.getComputedTop(), size - 10);
    } finally {
      owner.dispose();
    }
  }
}
console.log(JSON.stringify({ gridEndAlignmentAliases: true }));

for (const mode of ["width", "max", "min", "indefinite"]) {
  const owner = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setAlignContent(Align.Start);
  owner.setGridAutoFillColumns(80);
  owner.setGap(Gutter.All, 10);
  if (mode === "width") owner.setWidth(300);
  if (mode === "max") owner.setMaxWidth(300);
  if (mode === "min") owner.setMinWidth(300);
  const children = Array.from({ length: 5 }, (_, index) => {
    const child = Yoga.Node.create();
    child.setHeight(10);
    owner.insertChild(child, index);
    return child;
  });
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    const columns = mode === "min" ? 4 : mode === "indefinite" ? 1 : 3;
    assert.equal(children[columns].getComputedTop(), 20);
    assert.equal(children[columns].getComputedLeft(), 0);
    assert.equal(children[0].getComputedWidth(), 80);
    assert.equal(owner.getComputedWidth(), mode === "width" ? 300 : columns * 90 - 10);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ autoFillDefiniteMinMaxAndIntrinsic: true }));

for (const span of [1, 2]) {
  const owner = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setWidth(100);
  owner.setGridTemplateColumns(
    Array.from({ length: span }, () => ({ type: GridTrackType.MaxContent })),
  );
  const child = Yoga.Node.create();
  child.setMinWidth(0);
  child.setMeasureFunc(() => ({ width: 180, height: 20 }));
  if (span === 2) child.setGridColumnEndSpan(2);
  owner.insertChild(child, 0);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(child.getComputedWidth(), 180); // Max-content cannot shrink to the 100px container.
    owner.setWidth(300);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(child.getComputedWidth(), 180); // Nor stretch like auto tracks.
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ maxContentTracksAndSpans: true }));

for (const span of [1, 2]) {
  const owner = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setWidth(48);
  owner.setHeight(120);
  owner.setGap(Gutter.All, 4);
  owner.setGridTemplateColumns([{ type: GridTrackType.Fr, value: 1 }]);
  owner.setGridAutoRows([{ type: GridTrackType.MinContent }]);
  const child = Yoga.Node.create(),
    below = Yoga.Node.create();
  child.setMinWidth(0);
  child.setMinHeight(0);
  child.setMeasureFunc((width) => ({ width: 80, height: width < 80 ? 40 : 20 }));
  if (span === 2) child.setGridRowEndSpan(2);
  below.setHeight(10);
  owner.insertChild(child, 0);
  owner.insertChild(below, 1);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(child.getComputedHeight(), 40);
    assert.equal(below.getComputedTop(), 44);
    owner.setWidth(100);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(child.getComputedHeight(), 20);
    assert.equal(below.getComputedTop(), 24);
    assert.throws(() => {
      owner.setGridTemplateColumns([{ type: GridTrackType.MinContent }]);
    }, /minimum-inline/);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ minContentRowsWithResolvedInlineWidth: true }));

{
  const owner = Yoga.Node.create();
  const row = Yoga.Node.create();
  assert.equal(typeof owner.setGridTemplateColumnsSubgrid, "function");
  owner.setDisplay(Display.Grid);
  owner.setGridAutoRows([{ type: GridTrackType.MinContent }]);
  owner.setGridTemplateColumns(
    Array.from({ length: 6 }, () => ({ type: GridTrackType.Points, value: 40 })),
  );
  row.setDisplay(Display.Grid);
  row.setGridTemplateColumnsSubgrid(true);
  row.setGridColumnEndSpan(6);
  owner.insertChild(row, 0);
  Array.from({ length: 6 }, (_, index) => {
    const cell = Yoga.Node.create();
    cell.setMeasureFunc((width) => ({ width: 90, height: width < 90 ? 20 : 10 }));
    row.insertChild(cell, index);
    return cell;
  });
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedHeight(), 20);
    assert.equal(row.getComputedHeight(), 20);
    owner.setGridTemplateColumns(
      Array.from({ length: 6 }, () => ({ type: GridTrackType.Points, value: 100 })),
    );
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedHeight(), 10);
    assert.equal(row.getComputedHeight(), 10);
    row.setGridTemplateColumnsSubgrid(false);
    row.setGridTemplateColumns([{ type: GridTrackType.Points, value: 100 }]);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(row.getComputedHeight(), 60);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ subgridIntrinsicHeightReflowAndReset: true }));

{
  const owner = Yoga.Node.create();
  const child = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setGridTemplateColumns([{ type: GridTrackType.Points, value: 20 }]);
  owner.setGridTemplateRows([{ type: GridTrackType.Points, value: 20 }]);
  owner.setPadding(Yoga.EDGE_ALL, 20);
  child.setWidth(20);
  child.setHeight(20);
  owner.insertChild(child, 0);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedWidth(), 60);
    assert.equal(owner.getComputedHeight(), 60);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ intrinsicGridBorderBoxPadding: true }));

{
  const owner = Yoga.Node.create();
  const child = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setGridTemplateColumns([{ type: GridTrackType.Points, value: 20 }]);
  owner.setGridTemplateRows([{ type: GridTrackType.Points, value: 20 }]);
  owner.setPadding(Yoga.EDGE_ALL, 20);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedWidth(), 60);
    assert.equal(owner.getComputedHeight(), 60);
    child.setWidth(20);
    child.setHeight(20);
    owner.insertChild(child, 0);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    owner.removeChild(child);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedWidth(), 60);
    assert.equal(owner.getComputedHeight(), 60);
  } finally {
    child.dispose();
    owner.dispose();
  }
}
console.log(JSON.stringify({ emptyGridTracksAndRemoval: true }));

{
  const owner = Yoga.Node.create();
  owner.setDisplay(Display.Grid);
  owner.setWidth("max-content");
  owner.setGridTemplateColumns([
    { type: GridTrackType.Calculated, value: 50, pointOffset: 10 },
    { type: GridTrackType.MaxContent },
  ]);
  const first = Yoga.Node.create();
  const second = Yoga.Node.create();
  first.setWidth(20);
  first.setHeight(10);
  second.setWidth(40);
  second.setHeight(10);
  owner.insertChild(first, 0);
  owner.insertChild(second, 1);
  try {
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(owner.getComputedWidth(), 60);
    assert.equal(second.getComputedLeft(), 40);
    assert.equal(second.getComputedWidth(), 40);
    assert.equal(owner.getComputedHadOverflow(), true);

    owner.setWidth(100);
    owner.setGridTemplateColumns([
      { type: GridTrackType.Calculated, value: 10, pointOffset: -20 },
      { type: GridTrackType.Points, value: 10 },
    ]);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(second.getComputedLeft(), 0);

    assert.throws(() => {
      owner.setGridTemplateColumns([
        { type: GridTrackType.Calculated, value: Number.MAX_VALUE, pointOffset: 0 },
      ]);
    }, /finite percentage and point offset/);
    owner.calculateLayout(undefined, undefined, Direction.LTR);
    assert.equal(second.getComputedLeft(), 0); // Rejection happened before list mutation.
    assert.throws(() => {
      owner.setGridTemplateColumns([
        {
          type: GridTrackType.Minmax,
          min: { type: GridTrackType.Calculated, value: 50, pointOffset: 10 },
          max: { type: GridTrackType.Fr, value: 1 },
        },
      ]);
    }, /Calculated minmax bounds are not supported/);
  } finally {
    owner.dispose();
  }
}
console.log(JSON.stringify({ calculatedTracks: true, calculatedTrackValidation: true }));
