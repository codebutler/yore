import { expect, test } from "bun:test";
import { Table } from "../../gui/internal/widgets/table.ts";
import { makeTableHead } from "../../gui/internal/widgets/table-head.ts";
import { makeTableBody } from "../../gui/internal/widgets/table-body.ts";
import { makeTableRow } from "../../gui/internal/widgets/table-row.ts";
import { makeTableCell } from "../../gui/internal/widgets/table-cell.ts";
import { makeTableHeaderCell } from "../../gui/internal/widgets/table-header-cell.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 600,
    viewportHeight: 480,
    containingWidth: 600,
    containingHeight: 480,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text) => ({ width: text.length * 10, height: 20 }),
};

test("fixed tables align retained header/body columns and retain their minimum when narrowed", () => {
  const headers = [
    makeTableHeaderCell().w(100).text("Name"),
    makeTableHeaderCell().w(50).text("Size"),
  ];
  const cells = [makeTableCell().text("file"), makeTableCell().text("5 B")];
  const row = makeTableRow().children(cells);
  const table = new Table()
    .fixedLayout()
    .w(300)
    .children([
      makeTableHead().children([makeTableRow().children(headers)]),
      makeTableBody().children([row]),
    ]);
  const scene = new RetainedScene(table.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(headers[0].id).rect.width).toBe(200);
    expect(layout.get(headers[1].id).rect.width).toBe(100);
    for (let i = 0; i < 2; i++) {
      expect(layout.get(cells[i].id).rect.left).toBe(layout.get(headers[i].id).rect.left);
      expect(layout.get(cells[i].id).rect.width).toBe(layout.get(headers[i].id).rect.width);
    }
    expect(layout.get(row.id).rect.top).toBeGreaterThanOrEqual(
      layout.get(headers[0].id).rect.bottom,
    );
    scene.apply([{ type: "layout", id: table.id, changes: { width: { unit: "px", value: 80 } } }]);
    layout.flush(scene, environment);
    expect(layout.get(table.id).rect.width).toBe(150);
    expect(layout.get(cells[0].id).rect.width).toBe(100);
    expect(layout.get(cells[1].id).rect.width).toBe(50);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("fixed columns update across row groups and spanning cells without losing row identity", () => {
  const first = makeTableHeaderCell().w(100).text("First");
  const second = makeTableHeaderCell().w(50).text("Second");
  const merged = makeTableCell("Across both").columnSpan(2);
  const row = makeTableRow().children([merged]);
  const body = makeTableBody().children([row]);
  const table = new Table()
    .fixedLayout()
    .w(300)
    .children([makeTableHead().children([makeTableRow().children([first, second])]), body]);
  const scene = new RetainedScene(table.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect.width).toBe(300);
    scene.apply([{ type: "layout", id: first.id, changes: { width: { unit: "px", value: 50 } } }]);
    layout.flush(scene, environment);
    expect(layout.get(first.id).rect.width).toBe(150);
    expect(layout.get(second.id).rect.width).toBe(150);
    expect(layout.get(merged.id).rect.width).toBe(300);
    expect(scene.get(row.id).parent).toBe(body.id);
    const before = { ...layout.get(merged.id).rect };
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect).toEqual(before);
    scene.apply([{ type: "layout", id: body.id, changes: { hidden: true } }]);
    layout.flush(scene, environment);
    expect(layout.get(body.id).rect.height).toBe(0);
    scene.apply([{ type: "layout", id: body.id, changes: { hidden: false } }]);
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect).toEqual(before);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});
