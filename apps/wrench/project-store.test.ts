import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { computed, effect, root } from "../../sdk/std/signal.ts";
import { addControl } from "../../sdk/wren/runtime/form-model.ts";
import {
  addTest,
  blankProject,
  parseProject,
  projectResource,
  serializeProject,
  STARTUP_MAIN,
  DEFAULT_APP_SPEC,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  MAIN_WINDOW,
  createProjectStore,
  designTabId,
  codeTabId,
  resourceTabId,
  storeDataTabId,
  parseTabId,
} from "./project-store.ts";

describe("project store", () => {
  test("editing a form keeps embedded resources in the saved project", () => {
    const store = createProjectStore({
      ...blankProject(),
      resources: [{ name: "data.json", base64: "e30=" }],
    });
    store.addForm();
    expect(parseProject(store.serialize()).resources).toEqual([
      { name: "data.json", base64: "e30=" },
    ]);
  });

  test("editing an embedded resource saves its bytes and respects project locks", () => {
    const store = createProjectStore({
      ...blankProject(),
      resources: [{ name: "data.json", base64: "e30=" }],
    });
    expect(store.setResource("data.json", new TextEncoder().encode('{"word":"café"}'))).toBeNull();
    const saved = parseProject(store.serialize());
    expect(
      new TextDecoder().decode(
        requiredFixtureValue(
          projectResource(saved, "data.json"),
          'editing an embedded resource saves its bytes and respects project locks requires projectResource(saved, "data.json")',
        ),
      ),
    ).toBe('{"word":"café"}');
    expect(store.setResource("missing.json", new Uint8Array())).toContain("no resource");
    store.running.set(true);
    expect(store.setResource("data.json", new Uint8Array())).toContain("running");
    store.running.set(false);
    store.readOnly.set(true);
    expect(store.setResource("data.json", new Uint8Array())).toContain("read only");
  });

  test("Markdown resources stay readable when added and edited", () => {
    const store = createProjectStore(blankProject());
    expect(store.addResource("Help.md", new TextEncoder().encode("# Help\n"))).toBeNull();
    expect(store.serialize()).toContain("name: Help.md\n    text: |\n      # Help");
    expect(store.setResource("Help.md", new TextEncoder().encode("# Café\n"))).toBeNull();
    expect(parseProject(store.serialize()).resources).toEqual([
      { name: "Help.md", text: "# Café\n" },
    ]);
  });

  test("an embedded resource opens, closes, and restores as a document tab", () => {
    const store = createProjectStore({
      ...blankProject(),
      resources: [{ name: "data.json", base64: "e30=" }],
    });
    const id = resourceTabId("data.json");
    store.openResource("data.json");
    expect(store.activeTab.get()).toBe(id);
    expect(store.tabs.get().find((tab) => tab.id === id)?.kind).toBe("resource");
    store.closeTab(id);
    expect(store.tabs.get().some((tab) => tab.id === id)).toBe(false);
    expect(store.restoreTabs([id])).toEqual([id]);
    expect(store.tabs.get().map((tab) => tab.id)).toEqual([id]);
    store.openResource("missing.json");
    expect(store.tabs.get().map((tab) => tab.id)).toEqual([id]);
  });

  test("Store data tabs are unique, belong to their form, and restore only existing Stores", () => {
    const project = createProjectStore(blankProject());
    const first = project.activeForm.get();
    const form = requiredFixtureValue(
      project.storeOf(first),
      "Store data tabs are unique, belong to their form, and restore only existing Stores requires project.storeOf(first)",
    );
    const item = requiredFixtureValue(
      form.addTrayItem("Store"),
      'Store data tabs are unique, belong to their form, and restore only existing Stores requires form.addTrayItem("Store")',
    );
    const id = storeDataTabId(first, item);
    project.addForm();
    project.openStoreData(first, item);
    project.openStoreData(first, item);
    expect(project.tabs.get().filter((tab) => tab.id === id)).toHaveLength(1);
    expect(project.activeTab.get()).toBe(id);
    expect(project.activeForm.get()).toBe(first);
    expect(parseTabId(id)).toEqual({ id, kind: "data", unit: first, item });
    expect(project.restoreTabs([id, storeDataTabId(first, "gone")])).toEqual([id]);
    project.closeTab(id);
    project.openStoreData(first, "gone");
    expect(project.tabs.get()).toEqual([]);
    project.openStoreData(first, item);
    project.removeForm(first);
    expect(project.tabs.get().some((tab) => tab.id === id)).toBe(false);
  });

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
    store.follow.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    // Names belong to their form (M2): each form's first button is button1.
    expect(
      requiredFixtureValue(
        store.storeOf(two),
        "the follow store edits the active form, one undo history per form requires store .storeOf(two)",
      )
        .doc.get()
        .controls.map((c) => c.name),
    ).toEqual(["button1"]);
    store.openDesign("f_1");
    store.follow.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    expect(
      requiredFixtureValue(
        store.storeOf("f_1"),
        'the follow store edits the active form, one undo history per form requires store .storeOf("f_1")',
      )
        .doc.get()
        .controls.map((c) => c.name),
    ).toEqual(["button1"]);
    expect(store.follow.history.canUndo()).toBe(true);
    store.follow.history.undo();
    expect(
      requiredFixtureValue(
        store.storeOf("f_1"),
        'the follow store edits the active form, one undo history per form requires store.storeOf("f_1")',
      ).doc.get().controls,
    ).toEqual([]);
    expect(
      requiredFixtureValue(
        store.storeOf(two),
        "the follow store edits the active form, one undo history per form requires store.storeOf(two)",
      ).doc.get().controls,
    ).toHaveLength(1);
  });

  test("renames are checked across the project", () => {
    const store = createProjectStore(blankProject());
    const two = store.addForm();
    expect(store.follow.renameObject("", "Form1")).toMatch(/already the form Form1/);
    const mod = store.addModule();
    expect(store.renameModule(mod, "Form2")).toMatch(/already the form Form2/);
    expect(store.renameModule(mod, "Store")).toBeNull();
    expect(store.modules.get()[0].code).toBe("class Store {\n}\n");
    store.openDesign(two);
    expect(store.follow.renameObject("", "Store")).toMatch(/the module Store/);
    expect(store.follow.renameObject("", "Details")).toBeNull();
    expect(
      requiredFixtureValue(
        store.storeOf(two),
        "renames are checked across the project requires store.storeOf(two)",
      ).code.get(),
    ).toBe(`import "gui/form" for Form\n\nclass Details is Form {\n}\n`);
  });

  test("remove: tabs close; the startup moves", () => {
    const store = createProjectStore(blankProject());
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

  test("the last form can go: the startup becomes Main.run(); the panels follow a vacant store", () => {
    const store = createProjectStore(blankProject());
    expect(store.hasForms.get()).toBe(true);
    expect(store.removeForm("f_1")).toBeNull();
    expect(store.forms.get()).toEqual([]);
    expect(store.hasForms.get()).toBe(false);
    expect(store.info.get().startup).toBe(STARTUP_MAIN);
    expect(store.activeForm.get()).toBe("");
    // The vacant store takes nothing: an edit through the panels lands nowhere.
    store.follow.applyChange({ type: "create", token: "Text", x: 0, y: 0, dragged: false });
    expect(store.project.get().forms).toEqual([]);
    // A form comes back as usual, and the panels follow it.
    const back = store.addForm();
    expect(store.hasForms.get()).toBe(true);
    expect(store.activeForm.get()).toBe(back);
  });

  test("a project with no forms opens on the code of Main's module", () => {
    const project: ProjectDoc = {
      ...blankProject(),
      project: {
        name: "",
        description: "",
        startup: STARTUP_MAIN,
        icon: "",
        app: DEFAULT_APP_SPEC,
      },
      forms: [],
      modules: [
        { id: "m_util", name: "Util", code: "class Util {}\n" },
        { id: "m_main", name: "Main", code: "class Main {\n  static run() {}\n}\n" },
      ],
    };
    const store = createProjectStore(project);
    expect(store.tabs.get().map((t) => t.id)).toEqual(["code:m_main"]);
    expect(store.activeTab.get()).toBe("code:m_main");
    expect(serializeProject(parseProject(store.serialize()))).toBe(store.serialize());
    expect(parseProject(store.serialize()).forms).toEqual([]);
  });

  test("onEdit fires for form, module and project edits; serialize round-trips", () => {
    const store = createProjectStore(blankProject());
    const seen: number[] = [];
    store.onEdit((p) => seen.push(p.forms.length));
    store.follow.applyChange({ type: "create", token: "Text", x: 0, y: 0, dragged: false });
    const mod = store.addModule();
    store.setModuleCode(mod, "class Main {\n  static run() {}\n}\n");
    store.setInfo({ name: "Demo" });
    expect(seen.length).toBe(4);
    const text = store.serialize();
    expect(serializeProject(parseProject(text))).toBe(text);
    expect(parseProject(text).project).toEqual({
      name: "Demo",
      description: "",
      defaultTarget: "",
      startup: "f_1",
      icon: "",
      app: DEFAULT_APP_SPEC,
    });
  });

  test("while running every form is read-only; load reconciles stores by id", () => {
    const store = createProjectStore(blankProject());
    const two = store.addForm();
    const formTwo = requiredFixtureValue(
      store.storeOf(two),
      "while running every form is read-only; load reconciles stores by id requires store.storeOf(two)",
    );
    store.running.set(true);
    expect(
      requiredFixtureValue(
        store.storeOf("f_1"),
        'while running every form is read-only; load reconciles stores by id requires store.storeOf("f_1")',
      ).running.get(),
    ).toBe(true);
    expect(formTwo.running.get()).toBe(true);
    expect(store.addModule()).toBe("");
    store.running.set(false);
    const next = store.snapshot();
    const edited = {
      ...next,
      forms: next.forms.map((f) =>
        f.id === two
          ? { id: f.id, doc: addControl(f.doc, "Text", { rect: { x: 0, y: 0 } }).doc }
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

describe("Controls packs (F15.5)", () => {
  test("a pack's UserControl is in the Toolbox; placing it adds its import", async () => {
    const { parseLibrary } = await import("../../sdk/wren/runtime/libraries.ts");
    const STARS = "/Home/Library/Wrench/Controls/Stars.wrench";
    const stars = parseProject(
      await Bun.file(
        new URL("../../test-fixtures/wrench/star-rating.wrench", import.meta.url),
      ).text(),
    );
    const pack = parseLibrary(
      STARS,
      serializeProject({ ...stars, project: { ...stars.project, name: "Stars" }, forms: [] }),
    );
    if ("error" in pack) throw new Error(pack.error);
    const store = createProjectStore(blankProject(), {
      filePath: () => "/Home/Documents/Dinner.wrench",
    });
    expect(store.controls.get().has("Rating")).toBe(false);
    store.packs.set([pack]);
    expect(store.controls.get().has("Rating")).toBe(true);
    const before = store.follow.doc.get().code;
    store.follow.applyChange({ type: "create", token: "Rating", x: 10, y: 10, dragged: false });
    const after = store.follow.doc.get();
    expect(after.controls.map((c) => [c.type, c.name])).toEqual([["Rating", "rating1"]]);
    expect(after.code).toContain(`import "${STARS}" for Rating\n`);
    // A second one needs nothing more.
    store.follow.applyChange({ type: "create", token: "Rating", x: 10, y: 60, dragged: false });
    expect(store.follow.doc.get().code.split(STARS).length).toBe(2);
    // Undo takes the controls away. The import is code, whose undo is the
    // code editor's (as a handler stub's is): it stays, unused.
    store.follow.history.undo();
    store.follow.history.undo();
    expect(store.follow.doc.get().controls).toEqual([]);
    expect(store.follow.doc.get().code).toBe(
      before.replace("for Form\n", `for Form\nimport "${STARS}" for Rating\n`),
    );
  });
});

describe("Records (F16 § 3)", () => {
  test("add, rename, set the spec, remove; the assembled project carries them", () => {
    const store = createProjectStore(blankProject());
    const id = store.addRecord();
    expect(store.records.get().map((r) => r.name)).toEqual(["Record1"]);
    expect(store.renameRecord(id, "Form1")).toMatch(/already the form Form1/);
    expect(store.renameRecord(id, "Todo")).toBeNull();
    store.openRecord(id);
    expect(store.activeTab.get()).toBe(`record:${id}`);
    expect(store.tabs.get().filter((tab) => tab.id === `record:${id}`)).toHaveLength(1);
    store.openRecord(id);
    expect(store.tabs.get().filter((tab) => tab.id === `record:${id}`)).toHaveLength(1);
    expect(store.restoreTabs([`record:${id}`])).toEqual([`record:${id}`]);
    store.setRecordSpec(
      id,
      [
        { name: "text", type: "String" },
        { name: "done", type: "Bool", default: "false" },
      ],
      [{ when: 'text.value != ""', message: "Needs text." }],
    );
    expect(store.snapshot().records).toEqual([
      {
        id,
        name: "Todo",
        fields: [
          { name: "text", type: "String" },
          { name: "done", type: "Bool", default: "false" },
        ],
        rules: [{ when: 'text.value != ""', message: "Needs text." }],
      },
    ]);
    // A module cannot take the Record's names.
    const mod = store.addModule();
    expect(store.renameModule(mod, "Todo")).toMatch(/already the Record Todo/);
    expect(store.renameModule(mod, "TodoData")).toMatch(/plain shape/);
    store.removeRecord(id);
    expect(store.snapshot().records).toEqual([]);
    expect(store.tabs.get().some((tab) => tab.id === `record:${id}`)).toBe(false);
  });
});

test("importing and removing model resources persists bytes, closes tabs, and respects locks", () => {
  const store = createProjectStore(blankProject());
  const bytes = new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
  expect(store.addResource("triangle.obj", bytes)).toBeNull();
  expect(projectResource(parseProject(store.serialize()), "triangle.obj")).toEqual(bytes);
  expect(store.addResource("triangle.obj", bytes)).toContain("already exists");
  expect(store.addResource("../bad.obj", bytes)).toContain("plain resource");
  store.openResource("triangle.obj");
  store.running.set(true);
  expect(store.addResource("other.obj", bytes)).toContain("running");
  expect(store.removeResource("triangle.obj")).toContain("running");
  expect(store.tabs.get().some((t) => t.id === resourceTabId("triangle.obj"))).toBe(true);
  store.running.set(false);
  store.readOnly.set(true);
  expect(store.addResource("other.obj", bytes)).toContain("read only");
  expect(store.removeResource("triangle.obj")).toContain("read only");
  expect(projectResource(store.snapshot(), "triangle.obj")).toEqual(bytes);
  store.readOnly.set(false);
  expect(store.removeResource("triangle.obj")).toBeNull();
  expect(projectResource(store.snapshot(), "triangle.obj")).toBeNull();
  expect(store.tabs.get().some((t) => t.kind === "resource")).toBe(false);
});

test("test snapshots are resources one folder down, kept while the program runs", () => {
  const store = createProjectStore(blankProject());
  const png = new Uint8Array([137, 80, 78, 71]);
  expect(store.addResource("snapshots/a.png", png)).toBeNull();
  expect(projectResource(parseProject(store.serialize()), "snapshots/a.png")).toEqual(png);
  for (const bad of ["../a.png", "a\\b.png", "a/b.png", "snapshots/x/y.png", "snapshots/"])
    expect(store.addResource(bad, png)).toContain("plain resource");
  // Tests run beside a Start: their snapshots change; other resources wait.
  store.running.set(true);
  expect(store.addResource("snapshots/b.png", png)).toBeNull();
  expect(store.setResource("snapshots/a.png", new Uint8Array([1]))).toBeNull();
  expect(projectResource(store.snapshot(), "snapshots/a.png")).toEqual(new Uint8Array([1]));
  expect(store.removeResource("snapshots/b.png")).toBeNull();
  expect(projectResource(store.snapshot(), "snapshots/b.png")).toBeNull();
  expect(store.addResource("c.png", png)).toContain("running");
  store.running.set(false);
  // A read-only peer keeps them as they are.
  store.readOnly.set(true);
  expect(store.addResource("snapshots/c.png", png)).toContain("read only");
  expect(store.removeResource("snapshots/a.png")).toContain("read only");
});

describe("test files", () => {
  test("addTest adds a test file and opens its code tab; removeTest closes it", () => {
    const store = createProjectStore(blankProject());
    const id = store.addTest();
    expect(store.tests.get().map((t) => t.name)).toEqual(["Test1"]);
    expect(store.activeTab.get()).toBe(codeTabId(id));
    expect(store.testCode(id).get()).toContain('Testie.test("Test1")');
    store.setTestCode(id, "// edited\n");
    expect(store.project.get().tests[0].code).toBe("// edited\n");
    store.removeTest(id);
    expect(store.tests.get()).toEqual([]);
    expect(store.tabs.get().some((t) => t.unit === id)).toBe(false);
  });

  test("a loaded project's tests survive an edit and a save", () => {
    const { project, id } = addTest(blankProject());
    const store = createProjectStore(project);
    store.setInfo({ description: "edited" });
    requiredFixtureValue(
      store.storeOf(store.forms.get()[0].id),
      "a loaded project's tests survive an edit and a save requires store.storeOf(store.forms.get()[0].id)",
    ).setCode("// form edited\n");
    expect(store.snapshot().tests.map((t) => t.id)).toEqual([id]);
    expect(parseProject(store.serialize()).tests).toEqual(project.tests);
    const other = createProjectStore(blankProject());
    other.load(project);
    other.setInfo({ description: "edited" });
    expect(parseProject(other.serialize()).tests).toEqual(project.tests);
  });

  test("renameTest renames the file; tests are locked while running", () => {
    const store = createProjectStore(blankProject());
    const id = store.addTest();
    expect(store.renameTest(id, "Form1")).toMatch(/Form1/);
    expect(store.renameTest(id, "Checks")).toBeNull();
    expect(store.tests.get()[0].name).toBe("Checks");
    store.running.set(true);
    expect(store.addTest()).toBe("");
    expect(store.renameTest(id, "Other")).toMatch(/running/);
    store.removeTest(id);
    expect(store.tests.get()).toHaveLength(1);
  });
});

test("follow signal setters preserve opaque results, receivers, and active-store lookup", () => {
  const project = createProjectStore(blankProject());
  const secondId = project.addForm();
  const first = requiredFixtureValue(project.storeOf("f_1"), "initial form store");
  const second = requiredFixtureValue(project.storeOf(secondId), "second form store");
  const calls: string[] = [];
  const value = { marker: "first result" };
  const pending = Promise.resolve({ marker: "second result" });
  const firstSetter: { set(value: ReturnType<typeof first.selection.get>): unknown } =
    first.selection;
  firstSetter.set = function (selection) {
    expect(this).toBe(first.selection);
    expect(selection).toBe(first.selection.get());
    calls.push("first");
    return value;
  };
  const secondSetter: { set(value: ReturnType<typeof second.selection.get>): unknown } =
    second.selection;
  secondSetter.set = function (selection) {
    expect(this).toBe(second.selection);
    expect(selection).toBe(second.selection.get());
    calls.push("second");
    return pending;
  };
  const following: { set(value: ReturnType<typeof first.selection.get>): unknown } =
    project.follow.selection;
  project.openDesign("f_1");
  expect(following.set(first.selection.get())).toBe(value);
  project.openDesign(secondId);
  expect(following.set(second.selection.get())).toBe(pending);
  expect(calls).toEqual(["first", "second"]);
});
