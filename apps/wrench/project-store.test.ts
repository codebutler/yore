import { describe, expect, test } from "bun:test";
import { addControl } from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  parseProject,
  serializeProject,
  STARTUP_MAIN,
} from "../../sdk/wren/runtime/project-model.ts";
import { createProjectStore, designTabId, codeTabId } from "./project-store.ts";

describe("project store", () => {
  test("starts on the startup form's designer; the panels follow the active form", () => {
    const store = createProjectStore(blankProject());
    expect(store.tabs.get().map((t) => t.id)).toEqual(["design:f_1"]);
    expect(store.activeForm.get()).toBe("f_1");
    const two = store.addForm();
    expect(store.activeTab.get()).toBe(designTabId(two));
    expect(store.activeForm.get()).toBe(two);
    expect(store.follow.formName.get()).toBe("Form2");
    // A module's code tab keeps the last form in the panels.
    const mod = store.addModule();
    expect(store.activeTab.get()).toBe(codeTabId(mod));
    expect(store.activeForm.get()).toBe(two);
    store.openDesign("f_1");
    expect(store.follow.formName.get()).toBe("Form1");
  });

  test("the follow store edits the active form, one undo history per form", () => {
    const store = createProjectStore(blankProject());
    const two = store.addForm();
    store.follow.applyChange({ type: "create", token: "button", x: 10, y: 10, dragged: false });
    // Names belong to their form (M2): each form's first button is button1.
    expect(
      store
        .storeOf(two)!
        .doc.get()
        .controls.map((c) => c.name),
    ).toEqual(["button1"]);
    store.openDesign("f_1");
    store.follow.applyChange({ type: "create", token: "button", x: 10, y: 10, dragged: false });
    expect(
      store
        .storeOf("f_1")!
        .doc.get()
        .controls.map((c) => c.name),
    ).toEqual(["button1"]);
    expect(store.follow.history.canUndo()).toBe(true);
    store.follow.history.undo();
    expect(store.storeOf("f_1")!.doc.get().controls).toEqual([]);
    expect(store.storeOf(two)!.doc.get().controls).toHaveLength(1);
  });

  test("renames are checked across the project", () => {
    const store = createProjectStore(blankProject());
    const two = store.addForm();
    expect(store.follow.renameObject("", "Form1")).toMatch(/already the form Form1/);
    const mod = store.addModule();
    expect(store.renameModule(mod, "Form2")).toMatch(/already the form Form2/);
    expect(store.renameModule(mod, "Store")).toBeNull();
    expect(store.modules.get()[0]!.code).toBe("class Store {\n}\n");
    store.openDesign(two);
    expect(store.follow.renameObject("", "Store")).toMatch(/the module Store/);
    expect(store.follow.renameObject("", "Details")).toBeNull();
    expect(store.storeOf(two)!.code.get()).toBe("class Details is Form {\n}\n");
  });

  test("remove: never the last form; tabs close; the startup moves", () => {
    const store = createProjectStore(blankProject());
    expect(store.removeForm("f_1")).toMatch(/at least one form/);
    const two = store.addForm();
    store.openCode(two);
    expect(store.removeForm("f_1")).toBeNull();
    expect(store.info.get().startup).toBe(two);
    expect(store.tabs.get().every((t) => t.unit === two)).toBe(true);
    const mod = store.addModule();
    store.removeModule(mod);
    expect(store.modules.get()).toEqual([]);
    expect(store.tabs.get().some((t) => t.unit === mod)).toBe(false);
  });

  test("onEdit fires for form, module and project edits; serialize round-trips", () => {
    const store = createProjectStore(blankProject());
    const seen: number[] = [];
    store.onEdit((p) => seen.push(p.forms.length));
    store.follow.applyChange({ type: "create", token: "label", x: 0, y: 0, dragged: false });
    const mod = store.addModule();
    store.setModuleCode(mod, "class Main {\n  static run() {}\n}\n");
    store.setInfo({ startup: STARTUP_MAIN, name: "Demo" });
    expect(seen.length).toBe(4);
    const text = store.serialize();
    expect(serializeProject(parseProject(text))).toBe(text);
    expect(parseProject(text).project).toEqual({
      name: "Demo",
      description: "",
      startup: STARTUP_MAIN,
      icon: "",
    });
  });

  test("while running every form is read-only; load reconciles stores by id", () => {
    const store = createProjectStore(blankProject());
    const two = store.addForm();
    const formTwo = store.storeOf(two)!;
    store.running.set(true);
    expect(store.storeOf("f_1")!.running.get()).toBe(true);
    expect(formTwo.running.get()).toBe(true);
    expect(store.addModule()).toBe("");
    store.running.set(false);
    const next = store.snapshot();
    const edited = {
      ...next,
      forms: next.forms.map((f) =>
        f.id === two
          ? { id: f.id, doc: addControl(f.doc, "label", { rect: { x: 0, y: 0 } }).doc }
          : f,
      ),
    };
    store.load(edited);
    expect(store.storeOf(two)).toBe(formTwo);
    expect(formTwo.doc.get().controls).toHaveLength(1);
  });
});

test("a tab picked in the well is remembered behind a module's tab", () => {
  const store = createProjectStore(blankProject());
  const two = store.addForm();
  const mod = store.addModule();
  store.activeTab.set(designTabId("f_1"));
  store.activeTab.set(codeTabId(mod));
  expect(store.activeForm.get()).toBe("f_1");
  store.activeTab.set(codeTabId(two));
  store.activeTab.set(codeTabId(mod));
  expect(store.activeForm.get()).toBe(two);
});

test("closing the active tab leaves choosing the next one to the layout", () => {
  const store = createProjectStore(blankProject());
  const mod = store.addModule();
  expect(store.activeTab.get()).toBe(codeTabId(mod));
  store.closeTab(codeTabId(mod));
  expect(store.tabs.get().some((t) => t.id === codeTabId(mod))).toBe(false);
  expect(store.activeTab.get()).toBeNull();
});

test("closing a tab that is not active keeps the active one", () => {
  const store = createProjectStore(blankProject());
  const mod = store.addModule();
  store.closeTab(designTabId("f_1"));
  expect(store.activeTab.get()).toBe(codeTabId(mod));
});
