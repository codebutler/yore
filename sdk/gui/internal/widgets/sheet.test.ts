import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Sheet } from "./sheet.ts";

const position = { col: 2, row: 3 };
const selection = { start: { col: 1, row: 1 }, end: position };

test("Sheet retains immutable document and view state", () => {
  const document = {
    version: 1,
    cells: { A1: { v: "hello" } },
    cols: { A: 96 },
    rows: {},
    images: [
      {
        id: "logo",
        kind: "image" as const,
        anchor: { col: 1, row: 1 },
        w: 32,
        h: 24,
        src: "data:image/png;base64,AA==",
        alt: "Logo",
      },
    ],
  };
  const sheet = new Sheet(document)
    .activeCell(position)
    .selection(selection)
    .selectedImage("logo")
    .editable(true);

  expect(sheet.snapshot()).toMatchObject({
    kind: "sheet",
    state: {
      content: {
        sheet: {
          document,
          active: position,
          selection,
          selectedImageId: "logo",
          editable: true,
        },
      },
    },
  });

  document.cells.A1.v = "changed outside";
  position.col = 9;
  expect(sheet.snapshot().state.content.sheet).toMatchObject({
    document: { cells: { A1: { v: "hello" } } },
    active: { col: 2, row: 3 },
  });
});

test("Sheet routes focus and semantic renderer events through the recording renderer", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const sheet = new Sheet()
    .onSelectionChange((change) => seen.push(["selection", change]))
    .onCellCommit((commit) => seen.push(["commit", commit]))
    .onCellResize((resize) => seen.push(["resize", resize]))
    .onImageAction((action) => seen.push(["image", action]))
    .onClear((clear) => seen.push(["clear", clear]))
    .onFill((fill) => seen.push(["fill", fill]))
    .onHistory((request) => {
      seen.push(["history", request.action]);
      request.preventDefault();
    });
  sheet.mount(renderer, "sheet");

  sheet.focus();
  expect(renderer.commands).toEqual([{ type: "sheet", id: sheet.id, action: { type: "focus" } }]);

  const change = { active: position, selection };
  const commit = { position, text: "=A1+1" };
  const resize = { axis: "column" as const, index: 2, size: 120 };
  const image = { type: "move" as const, imageId: "logo", anchor: position };
  const clear = { selection };
  const fill = { origin: { col: 1, row: 1 }, selection };
  renderer.emit({ type: "sheet-selection-change", id: sheet.id, change });
  renderer.emit({ type: "sheet-cell-commit", id: sheet.id, commit });
  renderer.emit({ type: "sheet-resize", id: sheet.id, resize });
  renderer.emit({ type: "sheet-image-action", id: sheet.id, action: image });
  renderer.emit({ type: "sheet-clear", id: sheet.id, clear });
  renderer.emit({ type: "sheet-fill", id: sheet.id, fill });
  const historyResponse = renderer.emit({
    type: "sheet-history",
    id: sheet.id,
    action: "undo",
  });

  expect(seen).toEqual([
    ["selection", change],
    ["commit", commit],
    ["resize", resize],
    ["image", image],
    ["clear", clear],
    ["fill", fill],
    ["history", "undo"],
  ]);
  expect(historyResponse).toEqual({ type: "prevent-default" });
  expect(sheet.snapshot().state.content.sheet).toMatchObject({ active: position, selection });
});

test("Sheet's state reads back, and an unanswered history request leaves the editor's own undo", () => {
  const renderer = new RecordingRenderer();
  const document = { version: 1, cells: { A1: { v: 3 } }, cols: {}, rows: {}, images: [] };
  const sheet = new Sheet()
    .document(document)
    .activeCell({ col: 2, row: 3 })
    .selectedImage("logo")
    .editable(true)
    .onHistory(() => {});
  expect(sheet.getDocument()).toEqual(document);
  expect(sheet.getActiveCell()).toEqual({ col: 2, row: 3 });
  expect(sheet.getSelection()).toBeNull();
  expect(sheet.getSelectedImage()).toBe("logo");
  expect(sheet.isEditable()).toBe(true);
  sheet.mount(renderer, "sheet");
  expect(renderer.emit({ type: "sheet-history", id: sheet.id, action: "redo" })).not.toEqual({
    type: "prevent-default",
  });
});
