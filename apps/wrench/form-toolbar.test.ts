import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// The designer's picture of a form's toolbar and the model its Customize
// sheet arranges it through. Built on real stores, not the shipped fixtures.

import { expect, test } from "bun:test";
import { blankForm } from "../../sdk/wren/runtime/form-model.ts";
import { formToolbarModel, previewToolbar } from "./form-toolbar.ts";
import { createWrenchStore, type WrenchStore } from "./store.ts";

function add(store: WrenchStore, text: string, icon: string | null = null, group = ""): string {
  const id = requiredFixtureValue(
    store.addCommand(null, store.commands.get().length),
    "apps/wrench/form-toolbar.test.ts requires store.addCommand(null, store.commands.get().length)",
  );
  store.setCommandProp(id, "text", text);
  if (icon) store.setCommandProp(id, "icon", icon);
  if (group) store.setCommandProp(id, "group", group);
  return requiredFixtureValue(
    store.commands.get().find((c) => c.id === id),
    "apps/wrench/form-toolbar.test.ts requires store.commands.get().find((c) => c.id === id)",
  ).name;
}

test("the preview resolves the toolbar's names against the form's commands", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open", "folder");
  const save = add(store, "Save", "save");
  store.setToolbar({
    entries: [open, "separator", save, "flexible-space", "space"],
    labels: "icons-and-text",
  });
  expect(previewToolbar(store.doc.get())).toEqual({
    entries: [
      { label: "Open", icon: "folder", kind: "command" },
      { label: "", icon: null, kind: "separator" },
      { label: "Save", icon: "save", kind: "command" },
      { label: "", icon: null, kind: "flexible-space" },
      { label: "", icon: null, kind: "space" },
    ],
    labels: "icons-and-text",
  });
});

test("a toolbar name that is no command is left out, as a real window leaves it out", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open");
  store.setToolbar({ entries: [open], labels: "icons" });
  store.deleteCommands([store.commands.get()[0].id]);
  // Deleting a command takes it off the toolbar in the same step.
  expect(previewToolbar(store.doc.get()).entries).toEqual([]);
});

test("the sheet's model offers the form's commands and reads the store's toolbar", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open", "folder", "File");
  const model = formToolbarModel(store, () => {});
  expect(model.items.get()).toEqual([{ id: open, label: "Open", icon: "folder", group: "File" }]);
  expect(model.entries.get()).toEqual([]);
  store.setToolbar({ entries: [open], labels: "icons-and-text" });
  expect(model.entries.get()).toEqual([open]);
  expect(model.labels.get()).toBe("icons-and-text");
  // Reset goes back to an empty toolbar in the icons style.
  expect(model.defaults).toEqual({ entries: [], labels: "icons" });
});

test("a sheet edit is one History step; Reset is one more, and clears the toolbar", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open");
  const save = add(store, "Save");
  const model = formToolbarModel(store, () => {});
  const steps = () => store.history.timeline().steps.length;
  const before = steps();
  model.onChange({ entries: [open, "separator", save] });
  expect(store.toolbar.get().entries).toEqual([open, "separator", save]);
  expect(steps()).toBe(before + 1);
  model.onChange({ labels: "icons-and-text" });
  expect(steps()).toBe(before + 2);
  expect(store.toolbar.get()).toEqual({
    entries: [open, "separator", save],
    labels: "icons-and-text",
  });
  // What the sheet's Reset reports: the defaults, and the toolbar shown.
  model.onChange({
    entries: [...model.defaults.entries],
    labels: model.defaults.labels,
    hidden: false,
  });
  expect(steps()).toBe(before + 3);
  expect(store.toolbar.get()).toEqual({ entries: [], labels: "icons" });
  store.history.undo();
  expect(store.toolbar.get()).toEqual({
    entries: [open, "separator", save],
    labels: "icons-and-text",
  });
  expect(steps()).toBe(before + 3);
  model.dispose();
});

test("a refused edit says why and changes nothing", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open");
  store.setToolbar({ entries: [open], labels: "icons" });
  const said: string[] = [];
  const model = formToolbarModel(store, (message) => said.push(message));
  model.onChange({ entries: ["nope"] });
  expect(said).toEqual(['There is no command named "nope" on this form.']);
  expect(store.toolbar.get().entries).toEqual([open]);
  model.dispose();
});

test("a toolbar naming a missing command (a hand-edited file) can still be edited", () => {
  const form = blankForm();
  const store = createWrenchStore({ ...form, toolbar: { entries: ["ghost"], labels: "icons" } });
  const open = add(store, "Open");
  const said: string[] = [];
  const model = formToolbarModel(store, (message) => said.push(message));
  model.onChange({ entries: ["ghost", "separator", open] });
  expect(said).toEqual([]);
  expect(store.toolbar.get().entries).toEqual(["ghost", "separator", open]);
  // The unknown name may go, but a new one is still refused.
  model.onChange({ entries: [open] });
  expect(store.toolbar.get().entries).toEqual([open]);
  model.onChange({ entries: [open, "ghost"] });
  expect(said).toEqual(['There is no command named "ghost" on this form.']);
  model.dispose();
});

test("a read-only form or a running program refuses the edit with a message", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open");
  const save = add(store, "Save");
  const said: string[] = [];
  const model = formToolbarModel(store, (message) => said.push(message));
  store.readOnly.set(true);
  model.onChange({ entries: [open, save] });
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/can’t be changed/);
  expect(store.toolbar.get().entries).toEqual([]);
  // Asking for what is already there is not a refusal.
  model.onChange({ entries: [] });
  expect(said).toHaveLength(1);
  model.dispose();
});

test("the model's signals end with dispose()", () => {
  const store = createWrenchStore(blankForm());
  const open = add(store, "Open");
  const model = formToolbarModel(store, () => {});
  expect(model.items.get().map((offer) => offer.id)).toEqual([open]);
  model.dispose();
  // After the sheet is gone the store's edits no longer reach the model.
  add(store, "Save");
  expect(model.items.get().map((offer) => offer.id)).toEqual([open]);
});
