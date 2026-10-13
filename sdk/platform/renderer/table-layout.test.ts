import { RecordingRenderer } from "../../gui/widget-kernel.ts";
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
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "test");
  const scene = new RetainedScene(table.snapshot());
  const sync = () => {
    table.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
  };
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
    table.w(80);
    sync();
    layout.flush(scene, environment);
    expect(layout.get(table.id).rect.width).toBe(150);
    expect(layout.get(cells[0].id).rect.width).toBe(100);
    expect(layout.get(cells[1].id).rect.width).toBe(50);
  } finally {
    mounted.dispose();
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
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "test");
  const scene = new RetainedScene(table.snapshot());
  const sync = () => {
    table.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
  };
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect.width).toBe(300);
    first.w(50);
    sync();
    layout.flush(scene, environment);
    expect(layout.get(first.id).rect.width).toBe(150);
    expect(layout.get(second.id).rect.width).toBe(150);
    expect(layout.get(merged.id).rect.width).toBe(300);
    expect(scene.get(row.id).parent).toBe(body.id);
    const before = { ...layout.get(merged.id).rect };
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect).toEqual(before);
    body.hidden(true);
    sync();
    layout.flush(scene, environment);
    expect(layout.get(body.id).rect.height).toBe(0);
    body.hidden(false);
    sync();
    layout.flush(scene, environment);
    expect(layout.get(merged.id).rect).toEqual(before);
  } finally {
    mounted.dispose();
    layout.dispose();
    scene.dispose();
  }
});

test("automatic tables share intrinsic columns across header, body and spanning rows", () => {
  const table = new Table().w(300);
  const head = table.head().row();
  const first = head.headerCell("Name");
  const second = head.headerCell("Count");
  const row = table.body().row();
  const name = row.cell("A longer name");
  const count = row.cell("7");
  const merged = table.body().row().cell("Empty message").columnSpan(2);
  const layout = new SceneLayout();
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "test");
  const scene = new RetainedScene(table.snapshot());
  try {
    layout.flush(scene, environment);
    for (const group of table.childNodes)
      for (const row of group.childNodes)
        for (const cell of row.childNodes)
          renderer.commandResults.push({ type: "rect", rect: layout.get(cell.id).rect });
    renderer.emit({
      type: "resize",
      id: name.id,
      width: layout.get(name.id).rect.width,
      height: layout.get(name.id).rect.height,
    });
    table.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
    layout.flush(scene, environment);
    expect(layout.get(name.id).rect.width).toBeGreaterThan(100);
    expect(layout.get(count.id).rect.left).toBeGreaterThan(layout.get(name.id).rect.left);
    expect(layout.get(first.id).rect.width).toBe(layout.get(name.id).rect.width);
    expect(layout.get(second.id).rect.left).toBe(layout.get(count.id).rect.left);
    expect(layout.get(merged.id).rect.width).toBe(300);
    expect(layout.get(merged.id).rect.top).toBeGreaterThan(layout.get(row.id).rect.top);
  } finally {
    mounted.dispose();
    layout.dispose();
    scene.dispose();
  }
});

test("fixed sizing keeps exact authored widths at the minimum and follows table resize receipts", () => {
  const table = new Table().fixedLayout().wFull();
  const row = table.head().row();
  const first = row.headerCell("Name").w(280);
  row.headerCell("Kind").w(110);
  row.headerCell("Size").w(90);
  row.headerCell("Modified").w(150);
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "test");
  try {
    renderer.emit({ type: "resize", id: table.id, width: 630, height: 20 });
    expect(table.state.layout.columnTracks?.slice(0, 3)).toEqual([
      { unit: "px", value: 280 },
      { unit: "px", value: 110 },
      { unit: "px", value: 90 },
    ]);
    renderer.emit({ type: "resize", id: first.id, width: 280, height: 20 });
    expect(table.state.layout.columnTracks?.[0]).toEqual({ unit: "px", value: 280 });
    renderer.emit({ type: "resize", id: table.id, width: 1260, height: 20 });
    expect(table.state.layout.columnTracks?.[0]).toEqual({ unit: "px", value: 560 });
  } finally {
    mounted.dispose();
  }
});
