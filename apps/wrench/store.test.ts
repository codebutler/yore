import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  setCode,
  setMobileOverride,
  setProp,
  withMobileOverrides,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import { createWrenchStore, memoryClipboard, mobilePreviewItems } from "./store.ts";

function seeded(): WindowDoc {
  return addControl(blankForm(), "Button", { rect: { x: 40, y: 60 }, id: "c_a" }).doc;
}

describe("createWrenchStore", () => {
  test("mobile rows are opt-in, editable, removable, and undoable", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a"]);
    expect(store.hasMobileOverride("text")).toBe(false);
    expect(store.setMobileOverride("text", true)).toBeNull();
    expect(store.hasMobileOverride("text")).toBe(true);
    expect(store.sections.get()[0]?.specs?.map((spec) => spec.key)).toContain("mobile:text");
    expect(store.editProperty({ key: "mobile:text", value: "Phone", phase: "commit" })).toBeNull();
    expect(store.doc.get().controls[0].mobile?.text).toBe("Phone");
    expect(store.doc.get().controls[0].props.text).not.toBe("Phone");
    expect(store.history.undo()).toBe(true);
    expect(store.doc.get().controls[0].mobile?.text).not.toBe("Phone");
    expect(store.setMobileOverride("text", false)).toBeNull();
    expect(store.sections.get()[0]?.specs?.map((spec) => spec.key)).not.toContain("mobile:text");
  });

  test("state looks: add, edit, remove are named undo steps; a multi-selection edits all", () => {
    let seed = seeded();
    for (const id of ["c_b", "c_c", "c_d"])
      seed = addControl(seed, "Button", { rect: { x: 40, y: 100 }, id }).doc;
    const store = createWrenchStore(seed);
    const labels = () => store.history.timeline().steps.map((s) => s.label);
    store.selection.set(["c_a"]);
    expect(store.hasStateLook("selected")).toBe(false);
    expect(store.setStateLook("selected", true)).toBeNull();
    expect(store.hasStateLook("selected")).toBe(true);
    expect(labels().at(-1)).toBe("Add Selected Look");
    expect(store.sections.get().some((s) => s.id === "state:selected")).toBe(true);
    expect(
      store.editProperty({
        key: "state:selected:background",
        value: "accent@0.28",
        phase: "commit",
      }),
    ).toBeNull();
    expect(labels().at(-1)).toBe("Selected Background → accent@0.28");
    expect(store.doc.get().controls[0].states?.selected?.background).toBe("accent@0.28");
    const steps = labels().length;
    expect(store.setStateLook("selected", false)).toBeNull();
    expect(labels()).toHaveLength(steps + 1);
    expect(labels().at(-1)).toBe("Remove Selected Look");
    expect(store.doc.get().controls[0].states).toBeUndefined();
    expect(store.history.undo()).toBe(true);
    expect(store.hasStateLook("selected")).toBe(true);

    const all = ["c_a", "c_b", "c_c", "c_d"];
    store.selection.set(all);
    expect(store.hasStateLook("selected")).toBe(false);
    expect(store.sections.get().some((s) => s.id === "state:selected")).toBe(false);
    expect(store.setStateLook("selected", true)).toBeNull();
    expect(labels().at(-1)).toBe("Add Selected Look");
    expect(store.hasStateLook("selected")).toBe(true);
    expect(store.sections.get().some((s) => s.id === "state:selected")).toBe(true);
    expect(
      store.editProperty({ key: "state:selected:opacity", value: 0.5, phase: "commit" }),
    ).toBeNull();
    expect(labels().at(-1)).toBe("Selected Opacity → 0.5");
    for (const c of store.doc.get().controls) expect(c.states?.selected?.opacity).toBe(0.5);
    // One undo step takes back the whole edit, one more the whole add.
    expect(store.history.undo()).toBe(true);
    for (const c of store.doc.get().controls) expect(c.states?.selected?.opacity).toBeUndefined();
    expect(store.history.undo()).toBe(true);
    expect(store.doc.get().controls.filter((c) => c.states).length).toBe(1);
    expect(store.history.redo()).toBe(true);
    expect(store.setStateLook("selected", false)).toBeNull();
    expect(store.doc.get().controls.every((c) => c.states === undefined)).toBe(true);
    expect(labels().at(-1)).toBe("Remove Selected Look");
    expect(store.history.undo()).toBe(true);
    expect(store.doc.get().controls.every((c) => c.states?.selected)).toBe(true);
  });

  test("state looks are refused while read-only or running, or with nothing selected", () => {
    const store = createWrenchStore(seeded());
    expect(store.setStateLook("hover", true)).toMatch(/Select/);
    store.selection.set(["c_a"]);
    store.running.set(true);
    expect(store.setStateLook("hover", true)).toMatch(/running/);
    store.running.set(false);
    store.readOnly.set(true);
    expect(store.setStateLook("hover", true)).toMatch(/read-only/);
    expect(store.doc.get().controls[0].states).toBeUndefined();
  });

  test("click-to-place creates at the default size, selects it, and returns to the pointer", () => {
    const store = createWrenchStore(blankForm());
    const edits: WindowDoc[] = [];
    store.onEdit((doc) => edits.push(doc));
    store.armCreate("Text");
    expect(store.tool.get()).toEqual({ kind: "create", token: "Text" });
    store.applyChange({
      type: "create",
      token: "Text",
      x: 30,
      y: 40,
      width: 0,
      height: 0,
      dragged: false,
    });
    const [control] = store.doc.get().controls;
    expect(control).toMatchObject({ name: "text1", x: 30, y: 40, width: 100, height: 20 });
    expect(store.selection.get()).toEqual([control.id]);
    expect(store.tool.get()).toEqual({ kind: "pointer" });
    expect(edits).toHaveLength(1);
    expect(store.status.get()).toBe("text1 — 30, 40 × 100 × 20");
  });

  test("click operations may omit dimensions and still use the registry default size", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({ type: "create", token: "Text", x: 30, y: 40, dragged: false });
    expect(store.doc.get().controls[0]).toMatchObject({ x: 30, y: 40, width: 100, height: 20 });
  });

  test("draw-to-size keeps the rubber-banded rect", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({
      type: "create",
      token: "Button",
      x: 10,
      y: 20,
      width: 150,
      height: 50,
      dragged: true,
    });
    expect(store.doc.get().controls[0]).toMatchObject({
      x: 10,
      y: 20,
      width: 150,
      height: 50,
      props: { widthSizing: "fixed", heightSizing: "fixed" },
    });
  });

  test("an item's span is its Column Span, and only for a grid's child", () => {
    let doc = addControl(blankForm(), "Box", { rect: { x: 0, y: 0 }, id: "c_box" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "c_kid", parent: "c_box" }).doc;
    doc = setProp(doc, "c_kid", "colSpan", 2);
    doc = setProp(doc, "c_box", "flow", "column");
    const store = createWrenchStore(doc);
    const kid = () =>
      requiredFixtureValue(
        store.items.get().find((item) => item.id === "c_kid"),
        "an item's span is its Column Span, and only for a grid's child requires store.items.get().find((item) => item.id === \"c_kid\")",
      );
    expect(kid().span).toBeUndefined();
    store.selection.set(["c_box"]);
    expect(store.editProperty({ key: "flow", value: "grid", phase: "commit" })).toBeNull();
    expect(kid().span).toBe(2);
    expect(store.editProperty({ key: "flow", value: "row", phase: "commit" })).toBeNull();
    expect(kid().span).toBeUndefined();
  });

  test("move/resize/resizeForm commit through form-model and keep item identity", () => {
    const store = createWrenchStore(seeded());
    const before = store.items.get()[0];
    store.applyChange({ type: "move", ids: ["c_a"], dx: 10, dy: 20 });
    const afterMove = store.items.get()[0];
    expect(afterMove).toBe(before);
    expect(afterMove).toMatchObject({ x: 50, y: 80 });
    expect(afterMove.control).toBe(store.doc.get().controls[0]);
    store.applyChange({
      type: "resize",
      id: "c_a",
      handle: "se",
      x: 50,
      y: 80,
      width: 120,
      height: 40,
    });
    expect(store.items.get()[0]).toBe(before);
    expect(before).toMatchObject({ width: 120, height: 40 });
    store.resizeForm(600, 400);
    expect(store.formSize.get()).toEqual({ width: 600, height: 400 });
    expect(store.status.get()).toBe("Window1 — 600 × 400");
    // Items carry the registry minimum so the widget clamps per control.
    expect(before).toMatchObject({ minWidth: 20, minHeight: 20 });
  });

  test("a no-op gesture does not count as an edit", () => {
    const store = createWrenchStore(seeded());
    let edits = 0;
    store.onEdit(() => edits++);
    store.applyChange({ type: "move", ids: ["c_a"], dx: 0, dy: 0 });
    store.resizeForm(480, 320);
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
      token: "Text",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      dragged: false,
    });
    store.applyChange({
      type: "create",
      token: "Text",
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
    store.armCreate("Button");
    store.load(seeded());
    expect(store.doc.get().controls).toHaveLength(1);
    expect(store.items.get()).toHaveLength(1);
    expect(store.selection.get()).toEqual([]);
    expect(store.tool.get()).toEqual({ kind: "pointer" });
    expect(edits).toBe(0);
    expect(store.serialize()).toContain("name: button1\n");
    expect(() => {
      store.armCreate("gizmo");
    }).toThrow(/Unknown control type/);
  });
});

// ── F2: history, property edits, the Properties window signals, keys ──

import { wrenchChords, wrenchKeyCommand, wrenchShortcut, wrenchShortcutCommands } from "./store.ts";
import { formatShortcut, parseChord } from "../../sdk/gui/shortcuts.ts";

describe("history", () => {
  test("one undo step per gesture kind; undo/redo restore through the edit funnel", () => {
    const store = createWrenchStore(blankForm());
    const edits: WindowDoc[] = [];
    store.onEdit((doc) => edits.push(doc));
    expect(store.history.canUndo()).toBe(false);
    store.applyChange({
      type: "create",
      token: "Button",
      x: 40,
      y: 60,
      width: 0,
      height: 0,
      dragged: false,
    });
    const id = store.doc.get().controls[0].id;
    store.applyChange({ type: "move", ids: [id], dx: 10, dy: 10 });
    store.applyChange({ type: "resize", id, handle: "se", x: 50, y: 70, width: 120, height: 40 });
    store.resizeForm(600, 400);
    store.selection.set([id]);
    store.deleteSelection();
    expect(edits).toHaveLength(5);
    expect(store.doc.get().controls).toHaveLength(0);
    expect(store.history.undo()).toBe(true); // delete
    expect(store.doc.get().controls).toHaveLength(1);
    expect(store.history.undo()).toBe(true); // form resize
    expect(store.formSize.get()).toEqual({ width: 480, height: 320 });
    expect(store.history.undo()).toBe(true); // resize
    expect(store.doc.get().controls[0]).toMatchObject({ x: 50, y: 70, width: 100, height: 30 });
    expect(store.history.undo()).toBe(true); // move
    expect(store.doc.get().controls[0]).toMatchObject({ x: 40, y: 60 });
    expect(store.history.undo()).toBe(true); // create
    expect(store.doc.get().controls).toHaveLength(0);
    expect(store.history.undo()).toBe(false);
    expect(store.history.redo()).toBe(true);
    expect(store.doc.get().controls).toHaveLength(1);
    // Every restore reached the edit listeners (save + dirty), 6 restores.
    expect(edits).toHaveLength(11);
    // Items follow an undo without being rebuilt.
    expect(store.items.get()[0]?.id).toBe(id);
  });

  test("a property preview→commit gesture is ONE step landing on the pre-gesture doc; cancel is none", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a"]);
    expect(store.editProperty({ key: "left", value: 4, phase: "preview" })).toBeNull();
    expect(store.editProperty({ key: "left", value: 45, phase: "preview" })).toBeNull();
    expect(store.doc.get().controls[0]?.x).toBe(45);
    expect(store.history.canUndo()).toBe(false);
    expect(store.editProperty({ key: "left", value: 45, phase: "commit" })).toBeNull();
    expect(store.doc.get().controls[0]?.x).toBe(45);
    expect(store.history.undo()).toBe(true);
    expect(store.doc.get().controls[0]?.x).toBe(40);
    expect(store.history.undo()).toBe(false);
    store.history.redo();
    expect(store.doc.get().controls[0]?.x).toBe(45);

    store.editProperty({ key: "background", value: "#ff0000", phase: "preview" });
    expect(store.doc.get().controls[0]?.props.background).toBe("#ff0000");
    store.editProperty({ key: "background", value: "", phase: "cancel" });
    expect(store.doc.get().controls[0]?.props.background).toBeNull();
    expect(store.history.canRedo()).toBe(false); // redo stack untouched: no step recorded
    expect(store.history.canUndo()).toBe(true);
    // A commit without a preview is also one step.
    store.editProperty({ key: "text", value: "Go", phase: "commit" });
    expect(store.doc.get().controls[0]?.props.text).toBe("Go");
    store.history.undo();
    expect(store.doc.get().controls[0]?.props.text).toBe("button1");
    // An unchanged commit records nothing.
    store.history.redo();
    store.editProperty({ key: "text", value: "Go", phase: "commit" });
    store.history.undo();
    expect(store.doc.get().controls[0]?.props.text).toBe("button1");
  });

  test("undo during a preview keeps the last commit on the redo stack", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a"]);
    store.editProperty({ key: "text", value: "Hello", phase: "commit" });
    store.editProperty({ key: "left", value: 8, phase: "preview" });
    expect(store.doc.get().controls[0]?.x).toBe(8);
    expect(store.editorEpoch.get()).toBe(0);
    expect(store.history.undo()).toBe(true);
    expect(store.editorEpoch.get()).toBe(1);
    expect(store.doc.get().controls[0]?.props.text).toBe("button1");
    expect(store.doc.get().controls[0]?.x).toBe(40);
    expect(store.history.redo()).toBe(true);
    expect(store.doc.get().controls[0]?.props.text).toBe("Hello");
    expect(store.doc.get().controls[0]?.x).toBe(40);
  });

  test("a rejected value returns the message and puts the document back", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a"]);
    store.editProperty({ key: "name", value: "Go", phase: "preview" }); // ignored while typing
    expect(store.editProperty({ key: "name", value: "Go", phase: "commit" })).toMatch(
      /lowercase letter/,
    );
    expect(store.doc.get().controls[0]?.name).toBe("button1");
    expect(store.history.canUndo()).toBe(false);
    expect(store.editProperty({ key: "name", value: "go", phase: "commit" })).toBeNull();
    expect(store.doc.get().controls[0]?.name).toBe("go");
    expect(store.objects.get().map((o) => o.label)).toEqual(["Window1  Window", "go  Button"]);
    expect(store.status.get()).toBe("go — 40, 60 × 100 × 30");
  });

  test("load adopts a new baseline: nothing to undo", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({
      type: "create",
      token: "Text",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      dragged: false,
    });
    store.load(seeded());
    expect(store.history.canUndo()).toBe(false);
  });
});

describe("Properties window signals", () => {
  test("sections are memoized on the signature; values and MIXED follow the selection", () => {
    const store = createWrenchStore(seeded());
    store.applyChange({
      type: "create",
      token: "Button",
      x: 200,
      y: 200,
      width: 0,
      height: 0,
      dragged: false,
    });
    const [a, b] = store.doc.get().controls.map((c) => c.id);
    store.selection.set([a]);
    const first = store.sections.get();
    // Properties, then Events.
    expect(first).toHaveLength(2);
    expect(first[0]?.specs?.[0]?.label).toBe("(Name)");
    store.selection.set([b]);
    expect(store.sections.get()).toBe(first); // same type → same sections object
    expect(store.values.get().left).toBe(200);
    store.selection.set([a, b]);
    expect(store.sections.get()).not.toBe(first);
    expect([...store.mixed.get()].sort()).toEqual(["left", "tabIndex", "text", "top"]);
    expect(store.selectedObject.get()).toBe("*multi");
    expect(store.objects.get()[0]).toEqual({ value: "*multi", label: "(2 controls)" });
    store.selectObject("*multi");
    expect(store.selection.get()).toHaveLength(2);
    // (Name) dropped for multi; the shared rows stay (F17).
    const shared = store.sections.get()[0]?.specs ?? [];
    expect(shared.some((spec) => spec.key === "name")).toBe(false);
    expect(shared.some((spec) => spec.key === "allowDrop")).toBe(true);
    store.selectObject(a);
    expect(store.selection.get()).toEqual([a]);
    expect(store.selectedObject.get()).toBe(a);
    store.selectObject("");
    expect(store.selection.get()).toEqual([]);
    expect(store.values.get()).toMatchObject({ name: "Window1", width: 480 });
    // A multi-selection edit applies to all.
    store.selection.set([a, b]);
    store.editProperty({ key: "text", value: "Both", phase: "commit" });
    expect(store.doc.get().controls.map((c) => c.props.text)).toEqual(["Both", "Both"]);
    expect(store.mixed.get().includes("text")).toBe(false);
  });

  test("the sticky key resolves to its spec and to the type-to-edit row", () => {
    const store = createWrenchStore(seeded());
    store.selection.set(["c_a"]);
    store.propertyKey.set("tooltip");
    expect(store.propertySpec.get()?.label).toBe("Tooltip");
    expect(store.typeToEditKey()).toBe("tooltip");
    store.propertyKey.set("enabled");
    expect(store.typeToEditKey()).toBe("text");
    store.selection.set([]);
    expect(store.propertySpec.get()).toBeNull(); // the form has no `enabled`
    expect(store.typeToEditKey()).toBe("text");
  });
});

describe("edit and format commands", () => {
  function three() {
    let doc = blankForm();
    for (const [id, x] of [
      ["a", 10],
      ["b", 150],
      ["c", 300],
    ] as const)
      doc = addControl(doc, "Button", { rect: { x, y: 10 + x / 10 }, id }).doc;
    return doc;
  }

  test("copy/paste crosses two stores through one clipboard; each paste is one undo step", () => {
    const clipboard = memoryClipboard();
    const one = createWrenchStore(three(), { clipboard });
    const two = createWrenchStore(blankForm(), { clipboard });
    expect(two.canPaste()).toBe(false);
    one.selection.set(["a", "b"]);
    expect(one.copy()).toBe(true);
    expect(two.canPaste()).toBe(true);
    expect(two.paste()).toBe(true);
    expect(two.doc.get().controls.map((c) => c.name)).toEqual(["button1", "button2"]);
    expect(two.selection.get()).toEqual(two.doc.get().controls.map((c) => c.id));
    expect(two.history.undo()).toBe(true);
    expect(two.doc.get().controls).toHaveLength(0);
  });

  test("cut removes and fills the clipboard; duplicate offsets and selects the copy", () => {
    const store = createWrenchStore(three());
    store.selection.set(["c"]);
    expect(store.cut()).toBe(true);
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["a", "b"]);
    expect(store.paste()).toBe(true);
    expect(store.doc.get().controls.at(-1)).toMatchObject({ name: "button3", x: 300 });
    store.selection.set(["a"]);
    expect(store.duplicate()).toBe(true);
    const copy = requiredFixtureValue(
      store.doc.get().controls.at(-1),
      "cut removes and fills the clipboard; duplicate offsets and selects the copy requires store.doc.get().controls.at(-1)",
    );
    expect(copy).toMatchObject({ name: "button4", x: 20, y: 21 });
    expect(store.selection.get()).toEqual([copy.id]);
    store.history.undo();
    store.history.undo();
    store.history.undo();
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  test("z-order, format and nudge are single undo steps using the pick order", () => {
    const store = createWrenchStore(three());
    store.selection.set(["a"]);
    expect(store.bringToFront()).toBe(true);
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["b", "c", "a"]);
    expect(store.sendToBack()).toBe(true);
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["a", "b", "c"]);
    store.selection.set(["c", "a"]);
    expect(store.formatEnabled("align-left")).toBe(true);
    expect(store.format("align-left")).toBe(true);
    expect(store.doc.get().controls.map((c) => c.x)).toEqual([300, 150, 300]);
    expect(store.nudge({ dx: 0, dy: 1, ctrl: false, shift: false })).toBe(true);
    expect(store.doc.get().controls.map((c) => c.y)).toEqual([21, 25, 50]);
    store.history.undo();
    store.history.undo();
    expect(store.doc.get().controls.map((c) => c.x)).toEqual([10, 150, 300]);
  });

  test("lock is an undo step; a locked form refuses format and nudge and locks items", () => {
    const store = createWrenchStore(three());
    expect(store.format("lock")).toBe(true);
    expect(store.items.get().every((item) => item.locked)).toBe(true);
    store.selection.set(["a", "b"]);
    expect(store.formatEnabled("align-top")).toBe(false);
    store.nudge({ dx: 1, dy: 0, ctrl: false, shift: false });
    expect(store.doc.get().controls[0].x).toBe(10);
    store.history.undo();
    expect(store.doc.get().form.locked).toBe(false);
    expect(store.items.get().some((item) => item.locked)).toBe(false);
  });

  test("a sticky tool stays armed after placing; the pointer tool clears it", () => {
    const store = createWrenchStore(blankForm());
    store.armCreate("Text", true);
    const place = (x: number) => {
      store.applyChange({
        type: "create",
        token: "Text",
        x,
        y: 0,
        width: 0,
        height: 0,
        dragged: false,
      });
    };
    place(0);
    place(120);
    expect(store.doc.get().controls.map((c) => c.name)).toEqual(["text1", "text2"]);
    expect(store.tool.get()).toEqual({ kind: "create", token: "Text" });
    expect(store.sticky.get()).toBe(true);
    store.pointerTool();
    expect(store.sticky.get()).toBe(false);
    store.armCreate("Text");
    place(240);
    expect(store.tool.get()).toEqual({ kind: "pointer" });
  });
});

describe("wrenchKeyCommand", () => {
  const base = { ctrl: false, meta: false, alt: false, shift: false, inText: false };
  test("the designer's own keys: nudges, Escape and type-to-edit", () => {
    expect(wrenchKeyCommand({ ...base, key: "Escape" })).toEqual({ type: "pointer" });
    expect(wrenchKeyCommand({ ...base, key: "G" })).toEqual({ type: "type", text: "G" });
    expect(wrenchKeyCommand({ ...base, key: "1" })).toEqual({ type: "type", text: "1" });
    expect(wrenchKeyCommand({ ...base, key: "p" })).toEqual({ type: "type", text: "p" });
    expect(wrenchKeyCommand({ ...base, key: "ArrowLeft" })).toEqual({
      type: "nudge",
      dx: -1,
      dy: 0,
      ctrl: false,
      shift: false,
    });
    expect(wrenchKeyCommand({ ...base, key: "ArrowDown", ctrl: true, shift: true })).toEqual({
      type: "nudge",
      dx: 0,
      dy: 1,
      ctrl: true,
      shift: true,
    });
  });
  test("every other key is a command's, not the mapper's", () => {
    for (const key of ["F5", "F8", "F12", "Delete", "Backspace"])
      expect(wrenchKeyCommand({ ...base, key })).toBeNull();
    for (const key of ["c", "z", "d", "j", "p", ";"])
      expect(wrenchKeyCommand({ ...base, key, ctrl: true })).toBeNull();
  });
  test("typing wins: nothing fires from a text field or a local control", () => {
    expect(wrenchKeyCommand({ ...base, key: "ArrowLeft", inText: true })).toBeNull();
    expect(wrenchKeyCommand({ ...base, key: "ArrowUp", inLocalControl: true })).toBeNull();
    expect(wrenchKeyCommand({ ...base, key: "G", inText: true })).toBeNull();
    expect(wrenchKeyCommand({ ...base, key: "Escape", inLocalControl: true })).toBeNull();
    expect(wrenchKeyCommand({ ...base, key: "G", alt: true })).toBeNull();
    expect(wrenchKeyCommand({ ...base, key: " " })).toBeNull();
  });
});

describe("code (F4)", () => {
  function withButton() {
    const store = createWrenchStore(
      addControl(blankForm(), "Button", { rect: { x: 10, y: 10 }, id: "c_b" }).doc,
    );
    store.selection.set(["c_b"]);
    return store;
  }

  test("ensureHandler wires the event to a new, typed method in one step; after that it finds it", () => {
    const store = withButton();
    const caret = store.ensureHandler("button1", "Click");
    expect(store.doc.get().controls[0].handlers).toEqual({ Click: "button1Click" });
    const code = store.code.get();
    expect(code).toContain('import "gui/toolkit" for Window, PressSample, Button\n');
    expect(code).toContain("  button1Click(e as PressSample(of Button)) {\n    \n  }");
    expect(caret).toEqual({
      line: code.split("\n").findIndex((l) => l.includes("button1Click")) + 2,
      col: 5,
    });
    // Found, not written again.
    expect(store.ensureHandler("button1", "Click")).toEqual(caret);
    expect(store.code.get()).toBe(code);
    expect(store.history.timeline().steps.map((st) => st.label)).toEqual([
      "button1 Click → button1Click",
    ]);
    // Typing in the code is the editor's, not a model step.
    store.setCode(code.replace("    \n", '    System.print("hi")\n'));
    expect(store.history.timeline().steps).toHaveLength(1);
    // Undo takes the wiring back; the method stays (code is the editor's,
    // with its own undo).
    store.history.undo();
    expect(store.doc.get().controls[0].handlers).toBeUndefined();
    expect(store.code.get()).toContain("button1Click");
  });

  test("renaming a control leaves its handlers alone: the wiring is the control's", () => {
    const store = withButton();
    store.ensureHandler("button1", "Click");
    store.editProperty({ key: "name", value: "go", phase: "commit" });
    expect(store.doc.get().controls[0].handlers).toEqual({ Click: "button1Click" });
    expect(store.code.get()).toContain("  button1Click(e as PressSample(of Button)) {");
    expect(store.code.get()).not.toContain("go");
  });

  test("renaming the form renames its class", () => {
    const store = withButton();
    store.selection.set([]);
    store.editProperty({ key: "name", value: "Main", phase: "commit" });
    expect(store.doc.get().form.name).toBe("Main");
    expect(store.code.get()).toStartWith(
      `import "gui/toolkit" for Window\n\nclass Main is Window {`,
    );
  });

  test("a live Run locks the form but not its code (Edit and Continue)", () => {
    const store = withButton();
    store.running.set(true);
    const before = store.doc.get();
    expect(store.editProperty({ key: "text", value: "X", phase: "commit" })).toMatch(/running/);
    store.deleteSelection();
    expect(store.doc.get()).toBe(before);
    store.setCode("// live");
    expect(store.code.get()).toBe("// live");
    expect(store.doc.get().form).toBe(before.form);
    expect(store.doc.get().controls).toBe(before.controls);
    store.setCode(before.code);
    // Wiring a new handler changes the form: not while it runs.
    expect(store.ensureHandler("button1", "Click")).toBeNull();
    expect(store.doc.get().controls).toBe(before.controls);
  });

  test("a live Run still writes a wired method nobody wrote (code)", () => {
    const store = withButton();
    store.editProperty({ key: "on:Click", value: "", phase: "commit" });
    store.newHandler("Click", "go");
    store.setCode(
      store.code
        .get()
        .replace(/\n {2}go\(e as PressSample\(of Button\)\) \{\n {4}\n {2}\}\n/, "\n"),
    );
    expect(store.code.get()).not.toContain("go(");
    store.running.set(true);
    const controls = store.doc.get().controls;
    expect(store.ensureHandler("button1", "Click")).not.toBeNull();
    expect(store.code.get()).toContain("  go(e as PressSample(of Button)) {");
    expect(store.doc.get().controls).toBe(controls);
  });
});

describe("Outline panel", () => {
  function three() {
    let doc = seeded();
    doc = addControl(doc, "Text", { rect: { x: 200, y: 60 }, id: "c_b" }).doc;
    doc = addControl(doc, "Button", { rect: { x: 40, y: 160 }, id: "c_c" }).doc;
    return createWrenchStore(doc);
  }

  test("the outline follows the document in z-order", () => {
    const store = three();
    expect(store.outline.get().map((e) => e.control.name)).toEqual(["button1", "text1", "button2"]);
    store.selection.set(["c_a"]);
    store.bringToFront();
    expect(store.outline.get().map((e) => e.control.id)).toEqual(["c_b", "c_c", "c_a"]);
  });

  test("rename goes through the (Name) funnel: one undo step, same refusals", () => {
    const store = three();
    store.ensureHandler("button1", "Click");
    expect(store.renameObject("c_a", "go")).toBeNull();
    expect(store.doc.get().controls[0].name).toBe("go");
    // Its handler is a method like any other: its name stays.
    expect(store.code.get()).toContain("  button1Click(e as PressSample(of Button)) {");
    // Not bound to the selection: nothing was selected.
    expect(store.selection.get()).toEqual([]);
    expect(store.renameObject("c_b", "go")).toBe("There is already a control named go on Window1.");
    expect(store.renameObject("c_b", "Text")).toMatch(/lowercase letter/);
    expect(store.renameObject("c_b", "hide")).toMatch(/member of every form/);
    expect(store.renameObject("", "form1")).toMatch(/capital letter/);
    expect(store.renameObject("", "Main")).toBeNull();
    expect(store.code.get()).toContain("class Main is Window {");
    store.history.undo();
    expect(store.doc.get().form.name).toBe("Window1");
    store.history.undo();
    expect(store.doc.get().controls[0].name).toBe("button1");
    // Then the step that wired the handler.
    store.history.undo();
    expect(store.doc.get().controls[0].handlers).toBeUndefined();
    expect(store.history.canUndo()).toBe(false);
  });

  test("placeInStack is one step and keeps tabIndex", () => {
    const store = three();
    expect(store.placeInStack(["c_c"], 0)).toBe(true);
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["c_c", "c_a", "c_b"]);
    expect(store.doc.get().controls.map((c) => c.tabIndex)).toEqual([2, 0, 1]);
    expect(store.placeInStack(["c_c"], 0)).toBe(false);
    store.history.undo();
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["c_a", "c_b", "c_c"]);
  });

  test("placeInStack moves a block as one step, keeping its order", () => {
    const store = three();
    // The Outline hands its block in tree order; the index counts the rest.
    expect(store.placeInStack(["c_a", "c_b"], 1)).toBe(true);
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["c_c", "c_a", "c_b"]);
    store.history.undo();
    expect(store.doc.get().controls.map((c) => c.id)).toEqual(["c_a", "c_b", "c_c"]);
    expect(store.history.canUndo()).toBe(false);
  });

  test("selectOutline keeps the form apart from controls", () => {
    const store = three();
    store.selectOutline(["c_b", "c_a"], "c_a");
    // Picking order survives (Format's reference is the first).
    expect(store.selectionOrder.get()).toEqual(["c_b", "c_a"]);
    // A range that swept the form row drops it.
    store.selectOutline(["", "c_a", "c_b"], "c_b");
    expect(store.selection.get()).toEqual(["c_a", "c_b"]);
    // Acting on the form row selects it alone.
    store.selectOutline(["c_a", "c_b", ""], "");
    expect(store.selection.get()).toEqual([]);
    expect(store.selectedObject.get()).toBe("");
    store.selectOutline(["c_a", "gone"], "c_a");
    expect(store.selection.get()).toEqual(["c_a"]);
  });

  test("lock and hide reach the design items; select all skips hidden controls", () => {
    const store = three();
    const [a, b] = store.items.get();
    expect(store.setDesignFlag("c_a", "locked", true)).toBe(true);
    expect(store.setDesignFlag("c_b", "hidden", true)).toBe(true);
    expect(store.items.get()[0]).toBe(a);
    expect(a).toMatchObject({ locked: true, hidden: false });
    expect(b).toMatchObject({ locked: false, hidden: true });
    // A locked control does not nudge; the others do.
    store.selection.set(["c_a", "c_c"]);
    store.nudge({ dx: 1, dy: 0, ctrl: false, shift: false });
    expect(store.doc.get().controls.map((c) => c.x)).toEqual([40, 200, 50]);
    store.selectAll();
    expect(store.selection.get()).toEqual(["c_a", "c_c"]);
    store.history.undo();
    store.history.undo();
    expect(b).toMatchObject({ hidden: false });
    store.history.undo();
    expect(a).toMatchObject({ locked: false });
  });

  test("a control whose Visible is off is not drawn on the surface, in the variant shown", () => {
    const store = three();
    const doc = store.doc.get();
    const off = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_b"
          ? { ...c, props: { ...c.props, visible: false }, mobile: { visible: true } }
          : c.id === "c_c"
            ? { ...c, props: { ...c.props, visible: false }, binds: { visible: "true" } }
            : c,
      ),
    };
    store.load(off);
    const hiddenOf = (items: readonly { id: string; hidden?: boolean }[], id: string) =>
      items.find((item) => item.id === id)?.hidden;
    expect(hiddenOf(store.items.get(), "c_a")).toBe(false);
    expect(hiddenOf(store.items.get(), "c_b")).toBe(true);
    // A bound Visible is the run's to decide: drawn.
    expect(hiddenOf(store.items.get(), "c_c")).toBe(false);
    // The phone preview shows the phone's variant.
    expect(hiddenOf(mobilePreviewItems(store.items.get(), withMobileOverrides(off)), "c_b")).toBe(
      false,
    );
  });

  test("a live Run refuses outline edits without leaving an undo step", () => {
    const store = three();
    store.running.set(true);
    const before = store.doc.get();
    expect(store.renameObject("c_a", "Go")).toMatch(/running/);
    expect(store.placeInStack(["c_a"], 2)).toBe(false);
    expect(store.setDesignFlag("c_a", "hidden", true)).toBe(false);
    store.selection.set(["c_a"]);
    store.bringToFront();
    expect(store.doc.get()).toBe(before);
    expect(store.history.canUndo()).toBe(false);
  });
});

describe("containers (F8)", () => {
  function framed(): WindowDoc {
    return addControl(blankForm(), "Frame", {
      rect: { x: 100, y: 50, width: 200, height: 150 },
      id: "g",
    }).doc;
  }

  test("design items carry parent/container; draw-into and drag-out are one step each", () => {
    const store = createWrenchStore(framed());
    expect(store.items.get()[0]).toMatchObject({ id: "g", container: true });
    store.applyChange({
      type: "create",
      token: "Radio",
      x: 10,
      y: 20,
      width: 100,
      height: 24,
      dragged: true,
      parent: "g",
    });
    const radio = store.doc.get().controls[1];
    expect(radio).toMatchObject({ parent: "g", x: 10, y: 20 });
    expect(store.items.get()[1]).toMatchObject({ parent: "g" });
    store.applyChange({ type: "move", ids: [radio.id], dx: 100, dy: 50, parent: null });
    expect(store.doc.get().controls.at(-1)).toMatchObject({ x: 110, y: 70 });
    expect(
      requiredFixtureValue(
        store.doc.get().controls.at(-1),
        "design items carry parent/container; draw-into and drag-out are one step each requires store.doc.get().controls.at(-1)",
      ).parent,
    ).toBeUndefined();
    expect(
      requiredFixtureValue(
        store.items.get().find((i) => i.id === radio.id),
        "design items carry parent/container; draw-into and drag-out are one step each requires store.items.get().find((i) => i.id === radio.id)",
      ).parent,
    ).toBeUndefined();
    store.history.undo();
    expect(store.doc.get().controls[1].parent).toBe("g");
  });

  test("paste lands in the one selected container; the Outline nests and reparents", () => {
    const store = createWrenchStore(
      addControl(framed(), "Button", { rect: { x: 350, y: 10 }, id: "b" }).doc,
    );
    store.selection.set(["b"]);
    store.copy();
    store.selection.set(["g"]);
    store.paste();
    const pasted = requiredFixtureValue(
      store.doc.get().controls.at(-1),
      "paste lands in the one selected container; the Outline nests and reparents requires store.doc.get().controls.at(-1)",
    );
    expect(pasted.parent).toBe("g");
    expect(store.outline.get().map((e) => e.control.id)).toEqual(["g", "b"]);
    expect(store.outline.get()[0].children.map((e) => e.control.id)).toEqual([pasted.id]);
    // Outline drag of button1 into the Frame keeps it where it is on the form, clamped.
    expect(store.placeInStack(["b"], 0, "g")).toBe(true);
    const moved = requiredFixtureValue(
      store.doc.get().controls.find((c) => c.id === "b"),
      'paste lands in the one selected container; the Outline nests and reparents requires store.doc.get().controls.find((c) => c.id === "b")',
    );
    expect(moved.parent).toBe("g");
    expect(store.outline.get()[0].children.map((e) => e.control.id)).toEqual(["b", pasted.id]);
  });
});

describe("named history steps", () => {
  test("every designer step carries a name through undo and redo", () => {
    const store = createWrenchStore(blankForm());
    const place = (type: string, x: number) => {
      store.applyChange({ type: "create", token: type, x, y: 10, dragged: false });
    };
    place("Button", 10);
    place("Text", 100);
    const [button, label] = store.doc.get().controls;
    store.applyChange({ type: "move", ids: [button.id], dx: 10, dy: 0 });
    store.selection.set([button.id]);
    store.editProperty({ key: "text", value: "Go", phase: "commit" });
    store.renameObject(button.id, "ok");
    store.selection.set([button.id, label.id]);
    store.format("align-left");
    store.deleteSelection();
    const labels = () => store.history.timeline().steps.map((s) => s.label);
    expect(labels()).toEqual([
      "Add button1",
      "Add text1",
      "Move button1",
      "Text → Go",
      "Rename button1 → ok",
      "Align Lefts",
      "Delete 2 controls",
    ]);
    store.history.jumpTo(2);
    expect(store.doc.get().controls.map((c) => c.name)).toEqual(["button1", "text1"]);
    expect(labels()).toHaveLength(7);
    expect(store.history.timeline().position).toBe(2);
  });

  test("drag and drop settings are named steps (F17)", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({ type: "create", token: "ListView", x: 10, y: 10, dragged: false });
    store.selection.set([store.doc.get().controls[0].id]);
    store.editProperty({ key: "draggable", value: true, phase: "commit" });
    store.editProperty({ key: "allowDrop", value: true, phase: "commit" });
    store.selection.set([]);
    store.editProperty({ key: "allowDrop", value: true, phase: "commit" });
    expect(store.history.timeline().steps.map((s) => s.label)).toEqual([
      "Add listView1",
      "Draggable → True",
      "Allow Drop → True",
      "AllowDrop → True",
    ]);
    expect(store.doc.get().form.allowDrop).toBe(true);
  });

  test("restore takes a document as the recorded step, without clearing", () => {
    const store = createWrenchStore(blankForm());
    store.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    store.history.record("Restore 10:00");
    store.restore(blankForm());
    expect(store.doc.get().controls).toEqual([]);
    expect(store.history.timeline().steps.map((s) => s.label)).toEqual([
      "Add button1",
      "Restore 10:00",
    ]);
    store.history.undo();
    expect(store.doc.get().controls).toHaveLength(1);
  });

  test("command edits are named History steps; undo and redo them", () => {
    const store = createWrenchStore(blankForm());
    const file = requiredFixtureValue(
      store.addCommand(null, 0),
      "command edits are named History steps; undo and redo them requires store.addCommand(null, 0)",
    );
    store.setCommandProp(file, "text", "File");
    const open = requiredFixtureValue(
      store.addCommand(file, 0),
      "command edits are named History steps; undo and redo them requires store.addCommand(file, 0)",
    );
    store.setCommandProp(open, "text", "Open");
    store.setCommandProp(open, "shortcut", "ctrl+o");
    store.setCommandProp(open, "checked", true);
    const save = requiredFixtureValue(
      store.addCommand(file, 1),
      "command edits are named History steps; undo and redo them requires store.addCommand(file, 1)",
    );
    store.stepCommand(save, "up");
    store.deleteCommands([save]);
    expect(store.history.timeline().steps.map((s) => s.label)).toEqual([
      "Add Command newCommand",
      "newCommand Text → File",
      "Add Command fileNewCommand",
      "fileNewCommand Text → Open",
      "fileOpen Shortcut → Ctrl+O",
      "fileOpen Checked → true",
      "Add Command fileNewCommand",
      "Move up fileNewCommand",
      "Delete fileNewCommand",
    ]);
    expect(store.doc.get().commands.map((m) => m.name)).toEqual(["file", "fileOpen"]);
    store.history.undo(); // the delete
    expect(store.doc.get().commands.map((m) => m.id)).toEqual([file, save, open]);
    store.history.undo(); // the move up
    expect(store.doc.get().commands.map((m) => m.id)).toEqual([file, open, save]);
    store.history.redo();
    store.history.redo();
    expect(store.doc.get().commands).toHaveLength(2);
    // A refused value is a message, not a step.
    expect(store.setCommandProp(open, "shortcut", "Q")).toMatch(/Ctrl or Alt/);
    expect(store.history.timeline().steps).toHaveLength(9);
  });

  test("a command's handler is wired, not named; a control can't take its name", () => {
    const store = createWrenchStore(blankForm());
    const id = requiredFixtureValue(
      store.addCommand(null, 0),
      "a command's handler is wired, not named; a control can't take its name requires store.addCommand(null, 0)",
    );
    store.setCommandProp(id, "name", "item");
    // View Code wires the command's Run to a new method and writes it, typed.
    expect(store.ensureCommandHandler(id)).not.toBeNull();
    expect(store.doc.get().commands[0].handler).toBe("itemRun");
    expect(store.doc.get().code).toContain("  itemRun(e as CommandRunEvent) {");
    expect(store.doc.get().code).toContain('import "gui/commands" for CommandRunEvent');
    // Renaming the command leaves the method alone.
    store.setCommandProp(id, "name", "quit");
    expect(store.doc.get().commands[0].handler).toBe("itemRun");
    expect(store.doc.get().code).not.toContain("quit");
    store.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    const button = store.doc.get().controls[0].id;
    expect(store.renameObject(button, "quit")).toMatch(/command/);
    // Found the next time, not written again.
    expect(store.ensureCommandHandler(id)).not.toBeNull();
    expect(store.doc.get().code.match(/itemRun/g)).toHaveLength(1);
  });

  test("Events for a command: ensureHandler(name, Run) wires and writes the same stub", () => {
    const store = createWrenchStore(blankForm());
    const id = requiredFixtureValue(
      store.addCommand(null, 0),
      "Events for a command: ensureHandler(name, Run) wires and writes the same stub requires store.addCommand(null, 0)",
    );
    store.setCommandProp(id, "name", "save");
    expect(store.eventObjects.get().find((o) => o.name === "save")).toMatchObject({
      events: ["Run"],
      samples: { Run: "CommandRunEvent" },
    });
    expect(store.ensureHandler("save", "Run")).not.toBeNull();
    expect(store.doc.get().commands[0].handler).toBe("saveRun");
    expect(store.doc.get().code).toContain("saveRun(e as CommandRunEvent)");
  });

  test("deleting a command drops it from the toolbar, title list and popups in one step", () => {
    const store = createWrenchStore(blankForm());
    const a = requiredFixtureValue(
      store.addCommand(null, 0),
      "deleting a command drops it from the toolbar, title list and popups in one step requires store.addCommand(null, 0)",
    );
    store.setCommandProp(a, "name", "open");
    const b = requiredFixtureValue(
      store.addCommand(null, 1),
      "deleting a command drops it from the toolbar, title list and popups in one step requires store.addCommand(null, 1)",
    );
    store.setCommandProp(b, "name", "save");
    const popup = requiredFixtureValue(
      store.addPopup(),
      "deleting a command drops it from the toolbar, title list and popups in one step requires store.addPopup()",
    );
    store.setPopupItems(popup, ["open", "separator", "save"]);
    expect(store.setToolbar({ entries: ["open", "save"], labels: "icons" })).toBe(true);
    expect(store.setTitleCommands(["save", "separator", "open"])).toBe(true);
    const before = store.history.timeline().steps.length;
    expect(store.deleteCommands([a])).toBe(true);
    expect(store.history.timeline().steps).toHaveLength(before + 1);
    expect(store.toolbar.get().entries).toEqual(["save"]);
    expect(store.titleCommands.get()).toEqual(["save", "separator"]);
    expect(store.popups.get()[0].items).toEqual(["separator", "save"]);
    store.history.undo();
    expect(store.toolbar.get().entries).toEqual(["open", "save"]);
    expect(store.popups.get()[0].items).toEqual(["open", "separator", "save"]);
  });

  test("renaming a command or popup follows into the toolbar, title list and popups", () => {
    const store = createWrenchStore(blankForm());
    const a = requiredFixtureValue(
      store.addCommand(null, 0),
      "renaming a command or popup follows into the toolbar, title list and popups requires store.addCommand(null, 0)",
    );
    store.setCommandProp(a, "name", "open");
    const popup = requiredFixtureValue(
      store.addPopup(),
      "renaming a command or popup follows into the toolbar, title list and popups requires store.addPopup()",
    );
    store.setPopupItems(popup, ["open"]);
    store.setToolbar({ entries: ["open"], labels: "icons" });
    store.setTitleCommands(["open"]);
    expect(store.setCommandProp(a, "name", "openFile")).toBeNull();
    expect(store.toolbar.get().entries).toEqual(["openFile"]);
    expect(store.titleCommands.get()).toEqual(["openFile"]);
    expect(store.popups.get()[0].items).toEqual(["openFile"]);
    expect(store.renamePopup(popup, "context")).toBeNull();
    expect(store.popups.get()[0].name).toBe("context");
    // A control cannot take a popup's name, nor a popup a command's.
    expect(store.renamePopup(popup, "openFile")).toMatch(/command/);
    expect(
      requiredFixtureValue(
        store.history.timeline().steps.at(-1),
        "renaming a command or popup follows into the toolbar, title list and popups requires store.history.timeline().steps.at(-1)",
      ).label,
    ).toBe("Rename popup → context");
  });

  test("a refused text-led rename keeps command references intact", () => {
    const store = createWrenchStore(blankForm(), {
      rename: () => () => "Rename refused",
    });
    const id = requiredFixtureValue(
      store.addCommand(null, 0),
      "a refused text-led rename keeps command references intact requires store.addCommand(null, 0)",
    );
    const name = store.commands.get()[0].name;
    const popup = requiredFixtureValue(
      store.addPopup(),
      "a refused text-led rename keeps command references intact requires store.addPopup()",
    );
    store.setPopupItems(popup, [name]);
    store.setToolbar({ entries: [name], labels: "icons" });
    store.setTitleCommands([name]);
    expect(store.setCommandProp(id, "text", "Open")).toBe("Rename refused");
    expect(store.commands.get()[0]).toMatchObject({ name, text: "Open" });
    expect(store.toolbar.get().entries).toEqual([name]);
    expect(store.titleCommands.get()).toEqual([name]);
    expect(store.popups.get()[0].items).toEqual([name]);
    store.history.undo();
    expect(store.commands.get()[0].name).toBe(name);
    expect(store.toolbar.get().entries).toEqual([name]);
    store.setCommandProp(id, "text", null);
    expect(store.commands.get()[0].text).toBe("");
    expect(store.toolbar.get().entries).toEqual([name]);
  });

  test("a toolbar, title list or popup naming no command is refused with a reason", () => {
    const store = createWrenchStore(blankForm());
    const a = requiredFixtureValue(
      store.addCommand(null, 0),
      "a toolbar, title list or popup naming no command is refused with a reason requires store.addCommand(null, 0)",
    );
    store.setCommandProp(a, "name", "go");
    const popup = requiredFixtureValue(
      store.addPopup(),
      "a toolbar, title list or popup naming no command is refused with a reason requires store.addPopup()",
    );
    const base = store.history.timeline().steps.length;
    expect(() => store.setTitleCommands(["go", "gone"])).toThrow(/no command named "gone"/);
    expect(() => store.setToolbar({ entries: ["nope"], labels: "icons" })).toThrow(/"nope"/);
    expect(() => store.setPopupItems(popup, ["separator", "nope"])).toThrow(/"nope"/);
    // A toolbar's rules are not commands; a bad label style is its own reason.
    expect(
      store.setToolbar({
        entries: ["go", "space", "flexible-space", "separator"],
        labels: "icons",
      }),
    ).toBe(true);
    expect(() => store.setToolbar({ entries: [], labels: "text" as unknown as "icons" })).toThrow(
      /Toolbar labels/,
    );
    expect(store.history.timeline().steps).toHaveLength(base + 1);
    expect(store.titleCommands.get()).toEqual([]);
  });

  test("toolbar, title list and popup edits are single named steps; unchanged is no step", () => {
    const store = createWrenchStore(blankForm());
    const a = requiredFixtureValue(
      store.addCommand(null, 0),
      "toolbar, title list and popup edits are single named steps; unchanged is no step requires store.addCommand(null, 0)",
    );
    store.setCommandProp(a, "name", "go");
    const base = store.history.timeline().steps.length;
    expect(store.setToolbar({ entries: ["go"], labels: "icons-and-text" })).toBe(true);
    expect(store.setToolbar({ entries: ["go"], labels: "icons-and-text" })).toBe(false);
    expect(store.setTitleCommands(["go"])).toBe(true);
    expect(store.setTitleCommands(["go"])).toBe(false);
    const popup = requiredFixtureValue(
      store.addPopup(),
      "toolbar, title list and popup edits are single named steps; unchanged is no step requires store.addPopup()",
    );
    expect(store.setPopupItems(popup, ["go"])).toBe(true);
    expect(store.setPopupItems(popup, ["go"])).toBe(false);
    expect(store.deletePopup(popup)).toBe(true);
    expect(
      store.history
        .timeline()
        .steps.slice(base)
        .map((s) => s.label),
    ).toEqual(["Toolbar", "Title List", "Add Popup popup", "Edit Popup popup", "Delete popup"]);
    expect(store.popups.get()).toEqual([]);
    store.history.undo();
    expect(store.popups.get()).toHaveLength(1);
    // A read-only copy edits none of it.
    store.readOnly.set(true);
    expect(store.setToolbar({ entries: [], labels: "icons" })).toBe(false);
    expect(store.setTitleCommands([])).toBe(false);
    expect(store.addPopup()).toBeNull();
  });
});

describe("shared handlers in the designer (F11)", () => {
  function two() {
    let doc = blankForm();
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "b1" }).doc;
    return addControl(doc, "Text", { rect: { x: 0, y: 40 }, id: "l1" }).doc;
  }

  test("New handler… hands every selected control's event to a new method(e), one step", () => {
    const store = createWrenchStore(two());
    store.selection.set(["b1", "l1"]);
    const out = store.newHandler("Click", "keyClick");
    expect("caret" in out).toBe(true);
    expect(store.doc.get().controls.map((c) => c.handlers)).toEqual([
      { Click: "keyClick" },
      { Click: "keyClick" },
    ]);
    // A Button's and a Label's Click pass one class: the stub names it.
    expect(store.doc.get().code).toContain("keyClick(e as PressSample) {");
    expect(store.values.get()["on:Click"]).toBe("keyClick");
    expect(store.newHandler("Click", "not ok")).toEqual({
      error: "not ok is not a method name: letters, digits and underscores.",
    });
    // One step; undo takes the wiring back (the method is the code's).
    store.history.undo();
    expect(store.doc.get().controls[0].handlers).toBeUndefined();
  });

  test("New handler… with nothing selected wires the form's own event", () => {
    const store = createWrenchStore(two());
    expect("caret" in store.newHandler("Load", "loaded")).toBe(true);
    expect(store.doc.get().form.handlers).toEqual({ Load: "loaded" });
    expect(store.doc.get().code).toContain("  loaded(e as WindowLoadEvent) {");
    expect(store.values.get()["on:Load"]).toBe("loaded");
  });

  test("double-click on a control with a shared Click opens that method", () => {
    const store = createWrenchStore(
      setCode(two(), "class Window1 is Window {\n  shared(e) {\n    System.print(e)\n  }\n}\n"),
    );
    store.selection.set(["l1"]);
    // Only a method the form has is offered.
    expect(store.editProperty({ key: "on:Click", value: "nope", phase: "commit" })).toContain(
      "no option",
    );
    expect(store.editProperty({ key: "on:Click", value: "shared", phase: "commit" })).toBeNull();
    const caret = store.ensureHandler("text1", "Click");
    expect(caret?.line).toBe(3);
    expect(store.doc.get().code).not.toContain("text1Click");
  });
});

describe("WRENCH_SHORTCUTS", () => {
  // The window's commands take these (view.test.ts holds each to its
  // command); here, that every one is a chord the keymap parses.
  for (const on of ["other", "mac"] as const)
    test(`every hinted key is a keymap chord (${on})`, () => {
      for (const command of wrenchShortcutCommands())
        for (const chord of wrenchChords(command, on)) {
          const parsed = parseChord(chord);
          expect([command, parsed.key.length > 0]).toEqual([command, true]);
          expect(formatShortcut(chord, on).length).toBeGreaterThan(0);
        }
    });
  test("a command's second keys follow the one its hint teaches", () => {
    expect(wrenchChords("debug-step-into", "other")).toEqual(["f8", "f11"]);
    expect(wrenchChords("debug-step-over", "other")).toEqual(["shift+f8", "f10"]);
    expect(wrenchChords("debug-break", "other")).toEqual(["ctrl+pause", "ctrl+cancel"]);
    expect(wrenchChords("delete", "other")).toEqual(["delete", "backspace"]);
    expect(wrenchChords("delete", "mac")).toEqual(["backspace", "delete"]);
    expect(wrenchChords("run", "other")).toEqual(["f5"]);
    expect(wrenchChords("nothing", "other")).toEqual([]);
  });
  test("Redo is ⇧⌘Z on a Mac, Ctrl+Y elsewhere", () => {
    expect(wrenchShortcut("redo", "mac")).toBe("mod+shift+z");
    expect(wrenchShortcut("redo", "other")).toBe("mod+y");
  });
});

describe("sizing (Fixed / Hug / Fill)", () => {
  test("a handle drag makes its axis Fixed; a handle double-click makes it Hug; each one step", () => {
    const base = addControl(blankForm(), "Text", {
      rect: { x: 10, y: 10, width: 80, height: 20 },
      id: "l",
    }).doc;
    const store = createWrenchStore(base);
    expect(store.items.get()[0].sizing).toEqual({ width: "fixed", height: "fixed" });
    store.hugContents("l", ["width", "height"]);
    expect(store.doc.get().controls[0].props).toMatchObject({
      widthSizing: "hug",
      heightSizing: "hug",
    });
    expect(store.items.get()[0].sizing).toEqual({ width: "hug", height: "hug" });
    store.applyChange({
      type: "resize",
      id: "l",
      handle: "e",
      x: 10,
      y: 10,
      width: 120,
      height: 20,
    });
    expect(store.doc.get().controls[0]).toMatchObject({
      width: 120,
      props: { widthSizing: "fixed", heightSizing: "hug" },
    });
    const labels = store.history.timeline().steps.map((s) => s.label);
    expect(labels.slice(-2)).toEqual(["Size → Hug: text1", "Resize text1"]);
    store.history.undo();
    expect(store.doc.get().controls[0].props.widthSizing).toBe("hug");
  });

  test("a hugging Frame is as big as what is placed in it", () => {
    let d = addControl(blankForm(), "Frame", {
      rect: { x: 10, y: 10, width: 300, height: 200 },
      id: "g",
    }).doc;
    d = addControl(d, "Button", {
      rect: { x: 12, y: 24, width: 90, height: 30 },
      id: "b",
      parent: "g",
    }).doc;
    const store = createWrenchStore(d);
    store.selection.set(["g"]);
    store.editProperty({ key: "widthSizing", value: "hug", phase: "commit" });
    store.editProperty({ key: "heightSizing", value: "hug", phase: "commit" });
    expect(store.doc.get().controls[0]).toMatchObject({ width: 114, height: 66 });
  });
});

describe("grid Row Sizes in the designer", () => {
  function gridForm(): WindowDoc {
    let d = addControl(blankForm(), "Box", {
      rect: { x: 10, y: 10, width: 300, height: 200 },
      id: "g",
    }).doc;
    d = setProp(d, "g", "flow", "grid");
    return setProp(d, "g", "gridRowSizes", "1 2");
  }

  test("the item's flow carries a grid's Row Sizes", () => {
    const store = createWrenchStore(gridForm());
    expect(store.items.get()[0].flow).toMatchObject({ direction: "grid", rowSizes: "1 2" });
    store.selection.set(["g"]);
    store.editProperty({ key: "gridRowSizes", value: "", phase: "commit" });
    expect(
      requiredFixtureValue(
        store.items.get()[0].flow,
        "the item's flow carries a grid's Row Sizes requires store.items.get()[0].flow",
      ).rowSizes,
    ).toBeUndefined();
  });

  test("Properties refuses Row Sizes that are not shares and leaves the document alone", () => {
    const store = createWrenchStore(gridForm());
    store.selection.set(["g"]);
    const before = store.doc.get();
    for (const key of ["gridRowSizes", "mobile:gridRowSizes"]) {
      const message = store.editProperty({ key, value: "abc", phase: "commit" });
      expect(message).toMatch(/"abc" is not a positive number/);
      expect(store.doc.get()).toBe(before);
    }
    // A half-typed preview is not applied, and does not complain.
    expect(store.editProperty({ key: "gridRowSizes", value: "1 -", phase: "preview" })).toBeNull();
    expect(store.doc.get()).toBe(before);
    // A good one stores on the desktop and as a mobile override.
    expect(
      store.editProperty({ key: "gridRowSizes", value: " 1  3 ", phase: "commit" }),
    ).toBeNull();
    expect(store.doc.get().controls[0].props.gridRowSizes).toBe("1 3");
    expect(
      store.editProperty({ key: "mobile:gridRowSizes", value: "2", phase: "commit" }),
    ).toBeNull();
    expect(store.doc.get().controls[0].mobile?.gridRowSizes).toBe("2");
    // The mobile override is normalized as the desktop value is.
    expect(
      store.editProperty({ key: "mobile:gridRowSizes", value: " 2   1 ", phase: "commit" }),
    ).toBeNull();
    expect(store.doc.get().controls[0].mobile?.gridRowSizes).toBe("2 1");
  });

  test("the mobile preview shows the mobile document's flow", () => {
    const doc = setMobileOverride(gridForm(), "g", "gridRowSizes", "3 1");
    const store = createWrenchStore(doc);
    expect(
      requiredFixtureValue(
        store.items.get()[0].flow,
        "the mobile preview shows the mobile document's flow requires store.items.get()[0].flow",
      ).rowSizes,
    ).toBe("1 2");
    const shown = mobilePreviewItems(store.items.get(), withMobileOverrides(doc));
    expect(
      requiredFixtureValue(
        shown[0].flow,
        "the mobile preview shows the mobile document's flow requires shown[0].flow",
      ).rowSizes,
    ).toBe("3 1");
    expect(shown[0]).toMatchObject({ locked: true, resizable: false });
  });

  test("the mobile preview spans a grid's child by the mobile Column Span, and only in a mobile grid", () => {
    let doc = addControl(gridForm(), "Button", { rect: { x: 0, y: 0 }, id: "k", parent: "g" }).doc;
    doc = setProp(doc, "k", "colSpan", 2);
    doc = setMobileOverride(doc, "k", "colSpan", 3);
    const store = createWrenchStore(doc);
    const kid = (items: ReturnType<typeof mobilePreviewItems>) =>
      requiredFixtureValue(
        items.find((i) => i.id === "k"),
        'the mobile preview spans a grid\'s child by the mobile Column Span, and only in a mobile grid requires items.find((i) => i.id === "k")',
      );
    expect(kid(store.items.get()).span).toBe(2);
    expect(kid(mobilePreviewItems(store.items.get(), withMobileOverrides(doc))).span).toBe(3);
    const column = setMobileOverride(doc, "g", "flow", "column");
    expect(
      kid(mobilePreviewItems(store.items.get(), withMobileOverrides(column))).span,
    ).toBeUndefined();
  });
});

describe("the component tray (F16.3)", () => {
  test("add selects the item; its rows edit, rename and delete as single steps; a control pick clears it", () => {
    const store = createWrenchStore(seeded());
    const edits: WindowDoc[] = [];
    store.onEdit((doc) => edits.push(doc));
    const id = requiredFixtureValue(
      store.addTrayItem("Signal"),
      'add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.addTrayItem("Signal")',
    );
    expect(store.doc.get().tray).toMatchObject([{ id, kind: "Signal", name: "signal1" }]);
    expect(store.selectedTray.get()).toBe(id);
    expect(store.selectedObject.get()).toBe(id);
    expect(store.selection.get()).toEqual([]);
    expect(store.objects.get().map((o) => o.label)).toContain("signal1  Signal");
    // (Name), then the kind's rows by label; no Events for a Signal.
    expect(store.sections.get().map((s) => s.specs.map((p) => p.label))).toEqual([
      ["(Name)", "Type", "Value"],
    ]);
    expect(store.values.get()).toMatchObject({ name: "signal1", type: "", value: "" });
    expect(store.editProperty({ key: "value", value: "0", phase: "preview" })).toBeNull();
    expect(store.editProperty({ key: "value", value: "0", phase: "commit" })).toBeNull();
    expect(store.editProperty({ key: "type", value: "Num", phase: "commit" })).toBeNull();
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[0],
    ).toMatchObject({ type: "Num", value: "0" });
    // (Name) renames through the same funnel as a control's.
    expect(store.editProperty({ key: "name", value: "button1", phase: "commit" })).toMatch(
      /already a control/,
    );
    expect(store.editProperty({ key: "name", value: "count", phase: "commit" })).toBeNull();
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[0].name,
    ).toBe("count");
    expect(store.setObjectProperty(id, "value", "1")).toBeNull();
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[0].value,
    ).toBe("1");
    // A Timer: its rows and its Tick event row.
    const tick = requiredFixtureValue(
      store.addTrayItem("Timer"),
      'add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.addTrayItem("Timer")',
    );
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[1],
    ).toMatchObject({
      name: "timer1",
      props: { enabled: true, interval: 1000 },
    });
    expect(store.sections.get().map((s) => s.specs.map((p) => p.label))).toEqual([
      ["(Name)", "Enabled", "Interval"],
      ["Tick"],
    ]);
    expect(store.values.get()).toMatchObject({ enabled: true, interval: 1000, "on:Tick": "" });
    expect(store.defaults.get()).toMatchObject({ enabled: true, interval: 1000 });
    expect(store.editProperty({ key: "interval", value: 100, phase: "commit" })).toBeNull();
    // Events ▸ New handler… wires Tick and writes the typed stub, one step.
    expect("caret" in store.newHandler("Tick", "ticked")).toBe(true);
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[1],
    ).toMatchObject({
      props: { enabled: true, interval: 100 },
      handlers: { Tick: "ticked" },
    });
    expect(store.doc.get().code).toContain("ticked(e as TimerTickEvent)");
    expect(store.values.get()["on:Tick"]).toBe("ticked");
    expect(store.editProperty({ key: "on:Tick", value: "", phase: "commit" })).toBeNull();
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[1].handlers,
    ).toBeUndefined();
    // ensureHandler reaches a tray item by name (a double-click on the chip).
    expect(store.ensureHandler("timer1", "Tick")).not.toBeNull();
    expect(
      requiredFixtureValue(
        store.doc.get().tray,
        "add selects the item; its rows edit, rename and delete as single steps; a control pick clears it requires store.doc.get().tray",
      )[1].handlers,
    ).toEqual({ Tick: "timer1Tick" });
    expect(store.eventObjects.get().map((o) => o.name)).toContain("timer1");
    // Picking a control drops the tray selection; picking the chip back clears controls.
    store.selection.set(["c_a"]);
    expect(store.selectedTray.get()).toBeNull();
    expect(store.selectedObject.get()).toBe("c_a");
    store.selectObject(tick);
    expect(store.selection.get()).toEqual([]);
    expect(store.selectedTray.get()).toBe(tick);
    // Delete removes the selected item (one step); undo brings it back.
    const steps = edits.length;
    store.deleteSelection();
    expect(store.doc.get().tray).toHaveLength(1);
    expect(store.selectedTray.get()).toBeNull();
    expect(edits).toHaveLength(steps + 1);
    store.history.undo();
    expect(store.doc.get().tray).toHaveLength(2);
  });
});

describe("bound rows (F16.4)", () => {
  test("connecting a control's spec to a Store is one undoable edit", () => {
    const doc = addControl(blankForm(), "DataTable", {
      id: "table",
      name: "people",
      rect: { x: 10, y: 10 },
    }).doc;
    const store = createWrenchStore(doc);
    const edits: WindowDoc[] = [];
    store.onEdit((next) => edits.push(next));
    store.selection.set(["table"]);
    const table = {
      source: "items" as const,
      columns: [
        {
          id: "name",
          header: "name",
          cell: "item.name.value",
          width: 160,
          align: "left" as const,
          sortable: true,
        },
      ],
      rows: [],
    };
    expect(store.connectToStore("columns", table, "contacts", "selection")).toBeNull();
    expect(store.doc.get().controls[0]).toMatchObject({
      specs: { columns: table },
      binds: {
        items: { formula: "contacts" },
        selected: { formula: "contacts.selection", twoWay: true },
      },
    });
    expect(edits).toHaveLength(1);
    store.history.undo();
    expect(store.doc.get().controls[0].binds).toBeUndefined();
  });

  test("bind, rebind, two-way and unbind are single steps on the selected control; the grid's bound map follows", () => {
    const store = createWrenchStore(seeded());
    const edits: WindowDoc[] = [];
    store.onEdit((doc) => edits.push(doc));
    expect(store.bindFormula("text", "x", false)).toMatch(/Select one control/);
    store.selection.set(["c_a"]);
    expect(store.bound.get()).toEqual([]);
    expect(store.bindFormula("name", "x", false)).toMatch(/cannot hold a formula/);
    expect(store.bindFormula("text", "   ", false)).toMatch(/Write a formula/);
    expect(store.bindFormula("text", '"%(count.value) left"', false)).toBeNull();
    expect(store.bound.get()).toEqual([{ key: "text", formula: '"%(count.value) left"' }]);
    expect(store.doc.get().controls[0].props.text).toBe("button1");
    expect(edits).toHaveLength(1);
    expect(store.bindFormula("text", "label", true)).toBeNull();
    expect(store.bound.get()).toEqual([{ key: "text", formula: "label", twoWay: true }]);
    // The rename engine's half rewrites the text in place.
    expect(store.setFormulaText("c_a", "text", "caption", "Rename label → caption")).toBeNull();
    expect(store.bound.get()).toEqual([{ key: "text", formula: "caption", twoWay: true }]);
    expect(store.unbind("text")).toBeNull();
    expect(store.bound.get()).toEqual([]);
    expect(edits).toHaveLength(4);
    store.history.undo();
    expect(store.bound.get()).toEqual([{ key: "text", formula: "caption", twoWay: true }]);
    // Nothing bound: unbind is a no-op, not a step.
    store.selection.set([]);
    expect(store.unbind("text")).toBeNull();
  });
});
