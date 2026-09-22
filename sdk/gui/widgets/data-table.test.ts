import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { DataTable } from "./data-table.ts";

interface Row {
  readonly name: string;
}

const rows: readonly Row[] = [{ name: "Zulu" }, { name: "Alpha" }];

test("DataTable row adapters expose configured widgets and visible indices after sorting", () => {
  const configured: Array<{ row: Row; index: number }> = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows)
    .configureRow((row, index, widget) => {
      configured.push({ row, index });
      widget.semantics({ label: row.name });
    });

  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const renderedTable = table.childNodes[0];
  const header = renderedTable?.childNodes[0]?.childNodes[0]?.childNodes[0];
  expect(header).toBeDefined();
  renderer.emit({
    type: "press",
    id: header!.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  const context: Array<{ row: Row; index: number; x: number; y: number; shift: boolean }> = [];
  table.onRowContextMenu((row, index, info) =>
    context.push({ row, index, x: info.x, y: info.y, shift: info.modifiers.shift }),
  );
  const sortedRenderedTable = table.childNodes[0];
  const sortedBody = sortedRenderedTable?.childNodes[1];
  const alpha = sortedBody?.childNodes[0];
  expect(alpha).toBeDefined();
  renderer.emit({
    type: "context-press",
    id: alpha!.id,
    clientX: 42,
    clientY: 24,
    modifiers: { shift: true, alt: false, ctrl: false, meta: true },
  });

  expect(context).toEqual([{ row: rows[1], index: 0, x: 42, y: 24, shift: true }]);
  expect(configured.some((entry) => entry.row === rows[1] && entry.index === 0)).toBe(true);
  mounted.dispose();
});

test("DataTable invokes its empty context adapter with coordinates and modifiers", () => {
  const calls: Array<{ x: number; y: number; meta: boolean }> = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .onEmptyContextMenu((info) => calls.push({ x: info.x, y: info.y, meta: info.modifiers.meta }));
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const body = table.childNodes[0]?.childNodes[1];
  renderer.emit({
    type: "context-press",
    id: body!.id,
    clientX: 8,
    clientY: 9,
    modifiers: { shift: false, alt: false, ctrl: false, meta: true },
  });
  expect(calls).toEqual([{ x: 8, y: 9, meta: true }]);
  mounted.dispose();
});

test("DataTable leaves context presses unhandled without an adapter", () => {
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows);
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];

  expect(
    renderer.emit({
      type: "context-press",
      id: row!.id,
      clientX: 4,
      clientY: 5,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    }),
  ).toEqual({ type: "ignored" });
  mounted.dispose();
});

test("DataTable opens a row on double-click even when the click handler re-renders", () => {
  const opened: Row[] = [];
  const table = new DataTable<Row>()
    .columns([{ id: "name", header: "Name", accessor: (row) => row.name }])
    .data(rows);
  // Filer's selection handler: every click refreshes, rebuilding the rows.
  table.onRowClick(() => table.refresh()).onRowDblClick((row) => opened.push(row));
  const renderer = new RecordingRenderer();
  const mounted = table.mount(renderer, "root");
  const press = (clickCount: number) => {
    const row = table.childNodes[0]?.childNodes[1]?.childNodes[0];
    expect(row).toBeDefined();
    renderer.emit({
      type: "press",
      id: row!.id,
      button: 0,
      clientX: 10,
      clientY: 40,
      clickCount,
      bounds: { left: 0, top: 30, right: 100, bottom: 60, width: 100, height: 30 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  };
  press(1);
  expect(opened).toEqual([]);
  press(2);
  expect(opened).toEqual([rows[0]]);
  // Widget.onDoubleClick fires for every clickCount > 1, so a triple-click
  // opens the row as well.
  press(3);
  expect(opened).toEqual([rows[0], rows[0]]);
  mounted.dispose();
});
