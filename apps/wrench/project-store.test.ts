import { describe, expect, test } from "bun:test";
import { computed, effect, root } from "../../sdk/std/signal.ts";
import { addControl } from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  parseProject,
  serializeProject,
  STARTUP_MAIN,
} from "../../sdk/wren/runtime/project-model.ts";
import { MAIN_WINDOW, createProjectStore, designTabId, codeTabId } from "./project-store.ts";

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

describe("tabs per window", () => {
  test("tabs live in the main window until moved", () => {
    const store = createProjectStore(blankProject());
    expect(
      store
        .tabsIn(MAIN_WINDOW)
        .get()
        .map((t) => t.id),
    ).toEqual(["design:f_1"]);
    expect(store.frontWindow.get()).toBe(MAIN_WINDOW);
  });

  test("moving a tab to a window moves its record, activates it there and fronts that window", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.moveTabToWindow(codeTabId(mod), "editor1");
    expect(
      store
        .tabsIn(MAIN_WINDOW)
        .get()
        .map((t) => t.id),
    ).toEqual(["design:f_1"]);
    expect(
      store
        .tabsIn("editor1")
        .get()
        .map((t) => t.id),
    ).toEqual([codeTabId(mod)]);
    expect(store.activeIn("editor1").get()).toBe(codeTabId(mod));
    expect(store.frontWindow.get()).toBe("editor1");
    expect(store.activeTab.get()).toBe(codeTabId(mod));
  });

  test("activeTab is the front window's active tab", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.moveTabToWindow(codeTabId(mod), "editor1");
    store.activeIn(MAIN_WINDOW).set(designTabId("f_1"));
    store.focusWindow(MAIN_WINDOW);
    expect(store.activeTab.get()).toBe(designTabId("f_1"));
    store.focusWindow("editor1");
    expect(store.activeTab.get()).toBe(codeTabId(mod));
    // Writing an id activates it in its own window and fronts that window.
    store.activeTab.set(designTabId("f_1"));
    expect(store.frontWindow.get()).toBe(MAIN_WINDOW);
    expect(store.activeIn(MAIN_WINDOW).get()).toBe(designTabId("f_1"));
  });

  test("a closed window's tabs come back to the main window", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.moveTabToWindow(codeTabId(mod), "editor1");
    store.windowClosed("editor1");
    expect(
      store
        .tabsIn(MAIN_WINDOW)
        .get()
        .map((t) => t.id),
    ).toEqual(["design:f_1", codeTabId(mod)]);
    expect(store.tabsIn("editor1").get()).toEqual([]);
    expect(store.frontWindow.get()).toBe(MAIN_WINDOW);
  });

  test("a new tab opens in the main window, which comes to the front", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.moveTabToWindow(codeTabId(mod), "editor1");
    store.openCode("f_1");
    expect(
      store
        .tabsIn(MAIN_WINDOW)
        .get()
        .map((t) => t.id),
    ).toContain(codeTabId("f_1"));
    expect(store.frontWindow.get()).toBe(MAIN_WINDOW);
    expect(store.activeTab.get()).toBe(codeTabId("f_1"));
  });

  test("closing a tab forgets which window it was in", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.moveTabToWindow(codeTabId(mod), "editor1");
    store.closeTab(codeTabId(mod));
    store.openCode(mod);
    expect(
      store
        .tabsIn(MAIN_WINDOW)
        .get()
        .map((t) => t.id),
    ).toContain(codeTabId(mod));
  });
});

test("a window's tab list stays live when first read inside another computation", () => {
  const store = createProjectStore(blankProject());
  const mod = store.addModule();
  // The view maps tabsIn(...) inside its own computed, which re-runs.
  const names = computed(() =>
    store
      .tabsIn(MAIN_WINDOW)
      .get()
      .map((t) => t.id),
  );
  const seen: string[][] = [];
  const stop = effect(() => {
    seen.push([...names.get()]);
  });
  store.moveTabToWindow(codeTabId(mod), "editor1");
  store.moveTabToWindow(codeTabId(mod), MAIN_WINDOW);
  store.moveTabToWindow(codeTabId(mod), "editor1");
  expect(seen.at(-1)).toEqual(["design:f_1"]);
  stop();
});

test("a window's tab list outlives the view scope that first asked for it", () => {
  const store = createProjectStore(blankProject());
  const mod = store.addModule();
  // A view built, then disposed (a reload into the same store), asked first.
  const dispose = root((done) => {
    computed(() => store.tabsIn(MAIN_WINDOW).get().length).get();
    return done;
  });
  dispose();
  store.moveTabToWindow(codeTabId(mod), "editor1");
  expect(
    store
      .tabsIn(MAIN_WINDOW)
      .get()
      .map((t) => t.id),
  ).toEqual(["design:f_1"]);
});

describe("reopening stored tabs", () => {
  const ids = (store: ReturnType<typeof createProjectStore>) => store.tabs.get().map((t) => t.id);

  test("reopens the stored tabs the project still has, and only those", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    const form = store.addForm();
    store.closeTab(codeTabId(mod));
    store.closeTab(designTabId(form));
    store.closeTab(designTabId("f_1"));
    const opened = store.restoreTabs([
      codeTabId(mod),
      "design:f_gone",
      designTabId(form),
      "decl:Timer",
      "nonsense",
    ]);
    expect(opened).toEqual([codeTabId(mod), designTabId(form)]);
    expect(ids(store)).toEqual([codeTabId(mod), designTabId(form)]);
    expect(store.frontWindow.get()).toBe(MAIN_WINDOW);
  });

  test("the startup designer closes when the stored tabs do not include it", () => {
    const store = createProjectStore(blankProject());
    const mod = store.addModule();
    store.closeTab(codeTabId(mod));
    expect(ids(store)).toEqual(["design:f_1"]);
    store.restoreTabs([codeTabId(mod)]);
    expect(ids(store)).toEqual([codeTabId(mod)]);
  });

  test("nothing restorable leaves the initial tabs alone", () => {
    const store = createProjectStore(blankProject());
    expect(store.restoreTabs(["design:f_gone"])).toEqual([]);
    expect(ids(store)).toEqual(["design:f_1"]);
  });
});
