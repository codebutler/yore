import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { addControl, blankForm, type WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { createWrenchStore } from "./store.ts";
import { wrapControls } from "./wrap.ts";

function add(doc: WindowDoc, id: string, x: number, y: number, parent?: string, type = "Button") {
  return addControl(doc, type, {
    id,
    parent,
    rect: { x, y, width: type === "Box" ? 240 : 60, height: type === "Box" ? 160 : 24 },
  }).doc;
}

test("horizontal wrapping sorts spatially, keeps the gap, and is one undo step", () => {
  const original = add(add(blankForm(), "right", 120, 40), "left", 40, 40);
  const store = createWrenchStore(original);
  store.selection.set(["right", "left"]);
  store.selectOnly("right"); // Context-clicking the selection retains both.
  expect(store.wrapSelection("row")).toBe(true);
  const [box, left, right] = store.doc.get().controls;
  expect(box).toMatchObject({
    type: "Box",
    x: 40,
    y: 40,
    width: 140,
    height: 24,
    props: { flow: "row", gap: 20, padding: 0, items: "start" },
  });
  expect(left).toMatchObject({ id: "left", parent: box.id, width: 60, height: 24 });
  expect(right).toMatchObject({ id: "right", parent: box.id });
  expect(store.selection.get()).toEqual([box.id]);
  expect(store.history.undo()).toBe(true);
  expect(store.doc.get()).toEqual(original);
  expect(store.history.canUndo()).toBe(false);
  expect(store.history.redo()).toBe(true);
  expect(store.doc.get().controls[0].props.flow).toBe("row");
});

test("vertical wrapping keeps the common parent and selected subtrees", () => {
  let doc = add(blankForm(), "outer", 20, 20, undefined, "Box");
  doc = add(doc, "inner", 10, 10, "outer", "Box");
  doc = add(doc, "child", 5, 5, "inner");
  const result = requiredFixtureValue(
    wrapControls(doc, ["inner", "child"], "column"),
    'vertical wrapping keeps the common parent and selected subtrees requires wrapControls(doc, ["inner", "child"], "column")',
  );
  const box = requiredFixtureValue(
    result.doc.controls.find((c) => c.id === result.id),
    "vertical wrapping keeps the common parent and selected subtrees requires result.doc.controls.find((c) => c.id === result.id)",
  );
  expect(box).toMatchObject({ parent: "outer", x: 0, y: 0, props: { flow: "column" } });
  expect(
    requiredFixtureValue(
      result.doc.controls.find((c) => c.id === "inner"),
      'vertical wrapping keeps the common parent and selected subtrees requires result.doc.controls.find((c) => c.id === "inner")',
    ).parent,
  ).toBe(box.id);
  expect(
    requiredFixtureValue(
      result.doc.controls.find((c) => c.id === "child"),
      'vertical wrapping keeps the common parent and selected subtrees requires result.doc.controls.find((c) => c.id === "child")',
    ).parent,
  ).toBe("inner");
});

test("controls from different parents wrap at their common ancestor using measured geometry", () => {
  let doc = add(blankForm(), "outer", 20, 20, undefined, "Box");
  doc = add(doc, "a", 0, 0, "outer");
  doc = add(doc, "b", 100, 150);
  const store = createWrenchStore(doc);
  store.setLaidOut((id) => (id === "a" ? { x: 30, y: 10, width: 80, height: 30 } : null));
  store.selection.set(["b", "a"]);
  store.wrapSelection("column");
  const box = requiredFixtureValue(
    store.doc.get().controls.find((c) => store.selection.get().includes(c.id)),
    "controls from different parents wrap at their common ancestor using measured geometry requires store.doc.get().controls.find((c) => store.selection.get().includes(c.id))",
  );
  expect(box).toMatchObject({
    x: 50,
    y: 30,
    width: 80,
    height: 144,
    props: { flow: "column", gap: 90 },
  });
  expect(box.parent).toBeUndefined();
  expect(store.doc.get().controls.find((c) => c.id === "a")).toMatchObject({
    parent: box.id,
    width: 80,
    height: 30,
  });
});

test("empty and locked selections cannot wrap", () => {
  const doc = add(blankForm(), "a", 20, 20);
  expect(wrapControls(doc, [], "row")).toBeNull();
  expect(wrapControls({ ...doc, form: { ...doc.form, locked: true } }, ["a"], "row")).toBeNull();
  const store = createWrenchStore(doc);
  store.selection.set(["a"]);
  store.running.set(true);
  expect(store.wrapSelection("row")).toBe(false);
  store.running.set(false);
  store.readOnly.set(true);
  expect(store.wrapSelection("column")).toBe(false);
  expect(store.doc.get()).toEqual(doc);
});

test("wrapping keeps a tab slot and removes it from the new box's children", () => {
  let doc = addControl(blankForm(), "TabbedPane", {
    id: "tabs",
    rect: { x: 20, y: 20, width: 300, height: 200 },
  }).doc;
  doc = {
    ...doc,
    controls: doc.controls.map((c) => ({
      ...c,
      props: { ...c.props, tabLabels: "First\nSecond" },
    })),
  };
  doc = add(doc, "a", 20, 20, "tabs");
  doc = add(doc, "b", 20, 60, "tabs");
  const slot = requiredFixtureValue(
    doc.controls.find((c) => c.id === "a"),
    'wrapping keeps a tab slot and removes it from the new box\'s children requires doc.controls.find((c) => c.id === "a")',
  ).slot;
  const result = requiredFixtureValue(
    wrapControls(doc, ["a", "b"], "column"),
    'wrapping keeps a tab slot and removes it from the new box\'s children requires wrapControls(doc, ["a", "b"], "column")',
  );
  expect(result.doc.controls.find((c) => c.id === result.id)).toMatchObject({
    parent: "tabs",
    slot,
  });
  for (const child of result.doc.controls.filter((c) => c.parent === result.id)) {
    expect(child.slot).toBeUndefined();
  }
});

test("different tab pages wrap outside that pane, retaining the enclosing page", () => {
  let doc = blankForm();
  for (const id of ["outer", "inner"]) {
    doc = addControl(doc, "TabbedPane", {
      id,
      ...(id === "inner" ? { parent: "outer", slot: "Second" } : {}),
      rect: { x: 0, y: 0, width: 300, height: 200 },
    }).doc;
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === id ? { ...c, props: { ...c.props, tabLabels: "First\nSecond" } } : c,
      ),
    };
  }
  for (const slot of ["First", "Second"]) {
    doc = addControl(doc, "Button", {
      id: slot,
      parent: "inner",
      slot,
      rect: { x: 10, y: 10 },
    }).doc;
  }
  const result = requiredFixtureValue(
    wrapControls(doc, ["First", "Second"], "row"),
    'different tab pages wrap outside that pane, retaining the enclosing page requires wrapControls(doc, ["First", "Second"], "row")',
  );
  expect(result.doc.controls.find((c) => c.id === result.id)).toMatchObject({
    parent: "outer",
    slot: "Second",
  });
});
