import { describe, expect, test } from "bun:test";
import { addControl } from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  parseProject,
  serializeProject,
  STARTUP_MAIN,
  DEFAULT_APP_SPEC,
  type ProjectDoc,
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
    store.follow.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
    // Names belong to their form (M2): each form's first button is button1.
    expect(
      store
        .storeOf(two)!
        .doc.get()
        .controls.map((c) => c.name),
    ).toEqual(["button1"]);
    store.openDesign("f_1");
    store.follow.applyChange({ type: "create", token: "Button", x: 10, y: 10, dragged: false });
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
    expect(store.storeOf(two)!.code.get()).toBe(
      `import "gui/form" for Form\n\nclass Details is Form {\n}\n`,
    );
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
    store.follow.applyChange({ type: "create", token: "Label", x: 0, y: 0, dragged: false });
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
    store.follow.applyChange({ type: "create", token: "Label", x: 0, y: 0, dragged: false });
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
      app: DEFAULT_APP_SPEC,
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
          ? { id: f.id, doc: addControl(f.doc, "Label", { rect: { x: 0, y: 0 } }).doc }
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

describe("Controls packs (F15.5)", () => {
  test("a pack's UserControl is in the Toolbox; placing it adds its import", async () => {
    const { parseLibrary } = await import("../../sdk/wren/runtime/libraries.ts");
    const STARS = "/Home/Library/Wrench/Controls/Stars.wrench";
    const stars = parseProject(
      await Bun.file(new URL("./samples/star-rating.wrench", import.meta.url)).text(),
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
  });
});
