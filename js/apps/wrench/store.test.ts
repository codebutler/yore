import { describe, expect, test } from "bun:test";
import { addControl, blankForm, type FormDoc } from "./form-model.ts";
import { createWrenchStore } from "./store.ts";

function seeded(): FormDoc {
  return addControl(blankForm(), "button", { rect: { x: 40, y: 60 }, id: "c_a" }).doc;
}

describe("createWrenchStore", () => {
  test("click-to-place creates at the default size, selects it, and returns to the pointer", () => {
    const store = createWrenchStore(blankForm());
    const edits: FormDoc[] = [];
    store.onEdit((doc) => edits.push(doc));
    store.armCreate("label");
    expect(store.tool.get()).toEqual({ kind: "create", token: "label" });
    store.applyChange({
      type: "create",
      token: "label",
      x: 30,
      y: 40,
      width: 0,
      height: 0,
      dragged: false,
    });
    const [control] = store.doc.get().controls;
    expect(control).toMatchObject({ name: "Label1", x: 30, y: 40, width: 100, height: 20 });
    expect(store.selection.get()).toEqual([control!.id]);
    expect(store.tool.get()).toEqual({ kind: "pointer" });
    expect(edits).toHaveLength(1);
    expect(store.status.get()).toBe("Label1 — 30, 40 × 100 × 20");
  });

  test("draw-to-size keeps the rubber-banded rect", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({
      type: "create",
      token: "button",
      x: 10,
      y: 20,
      width: 150,
      height: 50,
      dragged: true,
    });
    expect(store.doc.get().controls[0]).toMatchObject({ x: 10, y: 20, width: 150, height: 50 });
  });

  test("move/resize/resizeSurface commit through form-model and keep item identity", () => {
    const store = createWrenchStore(seeded());
    const before = store.items.get()[0]!;
    store.applyChange({ type: "move", ids: ["c_a"], dx: 10, dy: 20 });
    const afterMove = store.items.get()[0]!;
    expect(afterMove).toBe(before);
    expect(afterMove).toMatchObject({ x: 50, y: 80 });
    expect(afterMove.control).toBe(store.doc.get().controls[0]!);
    store.applyChange({ type: "resize", id: "c_a", x: 50, y: 80, width: 120, height: 40 });
    expect(store.items.get()[0]).toBe(before);
    expect(before).toMatchObject({ width: 120, height: 40 });
    store.applyChange({ type: "resizeSurface", width: 600, height: 400 });
    expect(store.formSize.get()).toEqual({ width: 600, height: 400 });
    expect(store.status.get()).toBe("Form1 — 600 × 400");
    // Items carry the registry minimum so the widget clamps per control.
    expect(before).toMatchObject({ minWidth: 20, minHeight: 20 });
  });

  test("a no-op gesture does not count as an edit", () => {
    const store = createWrenchStore(seeded());
    let edits = 0;
    store.onEdit(() => edits++);
    store.applyChange({ type: "move", ids: ["c_a"], dx: 0, dy: 0 });
    store.applyChange({ type: "resizeSurface", width: 480, height: 320 });
    expect(edits).toBe(0);
  });

  test("selection is derived against live ids; delete and select-all", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a", "ghost"]);
    expect(store.selected.get().map((c) => c.id)).toEqual(["c_a"]);
    store.deleteSelection();
    expect(store.doc.get().controls).toEqual([]);
    expect(store.selection.get()).toEqual([]);
    expect(store.items.get()).toEqual([]);
    store.applyChange({
      type: "create",
      token: "label",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      dragged: false,
    });
    store.applyChange({
      type: "create",
      token: "label",
      x: 0,
      y: 50,
      width: 0,
      height: 0,
      dragged: false,
    });
    store.selection.set([]);
    store.selectAll();
    expect(store.selected.get()).toHaveLength(2);
    expect(store.status.get()).toBe("2 controls selected");
    store.deleteSelection();
    expect(store.doc.get().controls).toEqual([]);
  });

  test("load replaces the document without firing an edit and clears the selection", () => {
    const store = createWrenchStore(blankForm());
    let edits = 0;
    store.onEdit(() => edits++);
    store.selection.set(["x"]);
    store.armCreate("button");
    store.load(seeded());
    expect(store.doc.get().controls).toHaveLength(1);
    expect(store.items.get()).toHaveLength(1);
    expect(store.selection.get()).toEqual([]);
    expect(store.tool.get()).toEqual({ kind: "pointer" });
    expect(edits).toBe(0);
    expect(store.serialize()).toContain('"name": "Command1"');
    expect(() => store.armCreate("gizmo")).toThrow(/Unknown control type/);
  });
});
