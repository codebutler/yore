import { required as requireFixture } from "../../std/testing/required.ts";
import { z } from "zod";
import * as pm from "./project-model.ts";
import { formatParams, parseParams } from "./params.ts";
import { describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { addControl, setHandler } from "./form-model.ts";
import {
  PROJECT_VERSION,
  STARTUP_MAIN,
  WRONG_VERSION,
  DEFAULT_APP_SPEC,
  appSpecRecord,
  parseAppSpec,
  addForm,
  appSpecProblem,
  shareProject,
  splitExts,
  splitList,
  addModule,
  addTest,
  removeTest,
  renameTest,
  setTestCode,
  withoutTests,
  blankProject,
  codeOnlyProject,
  emptyProject,
  formAppProject,
  terminalProject,
  hasMainRun,
  locateLine,
  parseProject,
  projectFromRead,
  projectResource,
  projectNames,
  projectSource,
  removeForm,
  removeModule,
  renameModule,
  replaceForm,
  serializeProject,
  setModuleCode,
  setProjectInfo,
  startupLabel,
  validateModuleName,
  type ProjectDoc,
} from "./project-model.ts";
import { readYaml, writeYaml } from "./project-yaml.ts";
/** Validate the serialized fields inspected by these storage oracles. */
const projectFile = z.looseObject({
  project: z.record(z.string(), z.unknown()),
  windows: z.array(
    z.looseObject({ controls: z.array(z.looseObject({ handlers: z.unknown().optional() })) }),
  ),
  modules: z.array(z.record(z.string(), z.unknown())),
});
function validateProjectFile(value: unknown): asserts value is z.infer<typeof projectFile> {
  projectFile.parse(value);
}
const readFile = (text: string) => {
  const value: unknown = readYaml(text);
  validateProjectFile(value);
  // Keep the parser's exact object and key order for the serialized-order oracle.
  return value;
};

function twoForms(): ProjectDoc {
  let p = blankProject();
  const withButton = addControl(p.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_a" });
  p = replaceForm(p, "f_1", withButton.doc);
  p = addForm(p, "f_2").project;
  p = addModule(p, "m_1").project;
  return p;
}

describe("blank project / parse / serialize", () => {
  test("the empty project starts with no forms or modules", () => {
    const p = emptyProject();
    expect(p.forms).toEqual([]);
    expect(p.modules).toEqual([]);
    expect(p.project.app.entries).toEqual([]);
    expect(parseProject(serializeProject(p))).toEqual(p);
    const withForm = addForm(p, "f_first").project;
    expect(withForm.project.startup).toBe("f_first");
  });

  test("a blank project is one Window1, the startup form", () => {
    const p = blankProject();
    expect(p.version).toBe(PROJECT_VERSION);
    expect(p.forms.map((f) => f.doc.form.name)).toEqual(["Window1"]);
    expect(p.project.startup).toBe("f_1");
    expect(p.modules).toEqual([]);
    expect(parseProject("")).toEqual(p);
  });

  test("round-trips, byte-stable, in a fixed key order", () => {
    const p = twoForms();
    const text = serializeProject(p);
    expect(parseProject(text)).toEqual(p);
    expect(serializeProject(parseProject(text))).toBe(text);
    const json = readFile(text);
    expect(Object.keys(json)).toEqual(["version", "project", "windows", "modules"]);
    expect(Object.keys(json.windows[0])).toEqual(["id", "window", "controls", "commands", "code"]);
    expect(Object.keys(json.modules[0])).toEqual(["id", "name", "code"]);
  });

  test("embedded bytes travel with the project and resource names are checked", () => {
    const p = { ...blankProject(), resources: [{ name: "data/catalog.json", base64: "AAECAw==" }] };
    const text = serializeProject(p);
    const saved = parseProject(text);
    expect(serializeProject(saved)).toBe(text);
    expect([
      ...requireFixture(
        projectResource(saved, "data/catalog.json"),
        'project-model.test.ts:96: expected projectResource(saved, "data/catalog.json")',
      ),
    ]).toEqual([0, 1, 2, 3]);
    expect(projectResource(saved, "missing.json")).toBeNull();
    expect(() => parseProject(text.replace("data/catalog.json", "../catalog.json"))).toThrow(
      /relative resource path/,
    );
    expect(() => parseProject(text.replace("AAECAw==", "not base64"))).toThrow(/valid base64/);
  });

  test("text resources stay readable in YAML and return UTF-8 bytes", () => {
    const help = "# Café\n\nPress **Start**.\n";
    const text = serializeProject({
      ...blankProject(),
      resources: [{ name: "Help.md", text: help }],
    });
    expect(text).toContain("name: Help.md\n    text: |\n      # Café");
    const saved = parseProject(text);
    expect(saved.resources).toEqual([{ name: "Help.md", text: help }]);
    expect(
      new TextDecoder().decode(
        requireFixture(
          projectResource(saved, "Help.md"),
          'project-model.test.ts:113: expected projectResource(saved, "Help.md")',
        ),
      ),
    ).toBe(help);
    expect(serializeProject(saved)).toBe(text);
    expect(() => parseProject(text.replace("text: |", "base64: AA==\n    text: |"))).toThrow(
      /either text or base64/,
    );
  });

  test("a file of any other version is refused, never upgraded", () => {
    for (const version of [1, 2, 3, PROJECT_VERSION - 1, PROJECT_VERSION + 1, "4", undefined])
      expect(() => parseProject(writeYaml({ version, forms: [] }))).toThrow(WRONG_VERSION);
  });

  test("an old JSON project is refused as another version, not parsed", () => {
    const old = JSON.stringify({ version: 6, project: {}, forms: [], modules: [] }, null, 2);
    expect(() => parseProject(old)).toThrow(WRONG_VERSION);
    // Even one claiming this version: JSON is Wrench 6's format.
    expect(() => parseProject(`{"version": ${String(PROJECT_VERSION)}}`)).toThrow(WRONG_VERSION);
  });

  test("readable errors", () => {
    expect(() => parseProject("version: [7")).toThrow(/Not a Wrench project/);
    expect(() => parseProject("version: 7\nversion: 7\n")).toThrow(/Not a Wrench project/);
    expect(() => parseProject("- 1\n- 2\n")).toThrow(/not a mapping/);
    const v = PROJECT_VERSION;
    expect(() => parseProject(`version: ${String(v)}\nwindows: {}\n`)).toThrow(
      /windows must be an array/,
    );
    expect(() =>
      parseProject(`version: ${String(v)}\nwindows:\n  - id: f_1\n    window: 1\n`),
    ).toThrow(/windows\[0\]\.window must be an object/);
    const p = twoForms();
    const dupName = serializeProject(
      replaceForm(p, "f_2", {
        ...p.forms[1].doc,
        form: { ...p.forms[1].doc.form, name: "Window1" },
      }),
    );
    expect(() => parseProject(dupName)).toThrow(/are named "Window1"/);
    const dupId = serializeProject({ ...p, modules: [{ ...p.modules[0], id: "f_2" }] });
    expect(() => parseProject(dupId)).toThrow(/have the id "f_2"/);
  });

  test("the file stores one default target reference and derives its startup and run mode", () => {
    const p = formAppProject();
    const entries = [
      ...p.project.app.entries,
      {
        id: "wall",
        label: "Wallpaper",
        kind: "wallpaper" as const,
        category: "wallpaper",
        startup: "f_1",
      },
    ];
    const changed = setProjectInfo(p, {
      defaultTarget: "wall",
      app: { ...p.project.app, entries },
    });
    expect(changed.project.startup).toBe("f_1");
    expect(changed.project.app.kind).toBe("wallpaper");
    const file = readFile(serializeProject(changed));
    expect(file.project.defaultTarget).toBe("wall");
    expect(file.project).not.toHaveProperty("startup");
    expect(file.project.app).not.toHaveProperty("kind");
    expect(parseProject(serializeProject(changed))).toEqual(changed);
    expect(() =>
      parseProject(serializeProject(changed).replace("defaultTarget: wall", "defaultTarget: gone")),
    ).toThrow("must name a Run Target");
  });

  test("the made app's icon round-trips, and a project without one writes no key", () => {
    const p = twoForms();
    expect(readFile(serializeProject(p)).project).not.toHaveProperty("icon");
    const withIcon = setProjectInfo(p, { icon: "clock" });
    expect(parseProject(serializeProject(withIcon)).project.icon).toBe("clock");
    expect(setProjectInfo(withIcon, { icon: "clock" })).toBe(withIcon);
  });

  test("the app block round-trips; the defaults write no key", () => {
    const p = twoForms();
    expect(readFile(serializeProject(p)).project).not.toHaveProperty("app");
    const app = {
      ...DEFAULT_APP_SPEC,
      scheme: "notes",
      opens: ["note"],
      openExts: ["txt"],
      creates: [{ label: "Sticky Note", type: "note", defaultName: "Untitled note" }],
      packages: ["sample"],
    };
    const withApp = setProjectInfo(p, { app });
    const text = serializeProject(withApp);
    expect(readFile(text).project.app).toEqual({
      scheme: "notes",
      opens: ["note"],
      openExts: ["txt"],
      creates: [{ label: "Sticky Note", type: "note", defaultName: "Untitled note" }],
      packages: ["sample"],
    });
    expect(parseProject(text).project.app).toEqual(app);
    // An equal spec is no change; identity survives a re-share.
    expect(setProjectInfo(withApp, { app: { ...app } })).toBe(withApp);
    expect(shareProject(withApp, parseProject(text)).project).toBe(withApp.project);
  });

  test("file actions round-trip in the registry's matcher shape", () => {
    const app = {
      ...DEFAULT_APP_SPEC,
      fileActions: [
        {
          id: "subscribe",
          label: "Subscribe in Calendar",
          icon: "calendar-2",
          match: [{ ext: ["ics"], under: ["/Neighbors"] }],
        },
        { id: "unpack", label: "Unpack", icon: "", match: [{ ext: ["zip"] }], background: true },
      ],
    };
    const text = serializeProject(setProjectInfo(twoForms(), { app }));
    expect(readFile(text).project.app).toEqual({
      fileActions: [
        {
          id: "subscribe",
          label: "Subscribe in Calendar",
          icon: "calendar-2",
          match: { ext: "ics", under: "/Neighbors" },
        },
        { id: "unpack", label: "Unpack", match: { ext: "zip" }, background: true },
      ],
    });
    expect(parseProject(text).project.app).toEqual(app);
    const action = { id: "go", label: "Go", icon: "", match: [{ ext: ["txt"] }] };
    expect(appSpecProblem({ ...DEFAULT_APP_SPEC, fileActions: [action, action] })).toContain(
      "Two file actions",
    );
    expect(
      appSpecProblem({ ...DEFAULT_APP_SPEC, fileActions: [{ ...action, match: [{}] }] }),
    ).toContain("every file");
    expect(
      appSpecProblem({
        ...DEFAULT_APP_SPEC,
        fileActions: [{ ...action, match: [{ under: ["x"] }] }],
      }),
    ).toContain("absolute");
  });

  test("Open With extensions and credits round-trip, a credit by catalog name or written out", () => {
    const app = {
      ...DEFAULT_APP_SPEC,
      openExts: ["zip"],
      openWithExts: ["iso"],
      credits: [
        "libarchive",
        {
          name: "tinylib",
          version: "1.2",
          license: "MIT",
          url: "https://example.org",
          licenseFiles: ["vendor/tinylib/LICENSE"],
        },
      ],
    };
    const text = serializeProject(setProjectInfo(twoForms(), { app }));
    expect(readFile(text).project.app).toEqual({
      openExts: ["zip"],
      openWithExts: ["iso"],
      credits: app.credits,
    });
    expect(parseProject(text).project.app).toEqual(app);
    const problem = (change: Partial<typeof DEFAULT_APP_SPEC>) =>
      appSpecProblem({ ...DEFAULT_APP_SPEC, ...change });
    expect(problem({ openWithExts: [".iso"] })).toContain("not a file extension");
    expect(problem({ credits: ["no-such-library"] })).toContain("not in the credits catalog");
    expect(problem({ credits: [{ name: "x", license: "" }] })).toContain("needs its license");
    expect(
      problem({ credits: [{ name: "x", license: "MIT", licenseFiles: ["../secret"] }] }),
    ).toContain("not a license file");
    expect(() => parseAppSpec({ credits: [{ name: "x" }] })).toThrow("license must be a string");
  });

  test("verbs and events round-trip; their parameters read as name: type", () => {
    const app = {
      ...DEFAULT_APP_SPEC,
      verbs: [
        {
          name: "newNote",
          description: "Makes a note.",
          args: [
            { name: "text", type: "string" as const },
            { name: "due", type: "string" as const, optional: true },
          ],
          returns: "string" as const,
        },
      ],
      events: [
        { name: "saved", description: "", payload: [{ name: "path", type: "string" as const }] },
      ],
    };
    const p = setProjectInfo(twoForms(), { app });
    expect(parseProject(serializeProject(p)).project.app).toEqual(app);
    expect(parseParams("text: string, count: int, any")).toEqual([
      { name: "text", type: "string" },
      { name: "count", type: "int" },
      { name: "any", type: "any" },
    ]);
    expect(parseParams("text: str")).toContain("is not a type");
    expect(parseParams("a, a")).toContain("named twice");
    expect(formatParams(app.verbs[0].args)).toBe("text: string, due?: string");
    expect(parseParams("text: string, due?: string")).toEqual(app.verbs[0].args);
    expect(appSpecProblem({ ...app, verbs: [app.verbs[0], app.verbs[0]] })).toContain("Two verbs");
    expect(appSpecProblem({ ...app, events: [{ ...app.events[0], name: "Saved" }] })).toContain(
      "event name",
    );
  });

  test("an app block that says something impossible is refused", () => {
    const bad = (app: string) =>
      [
        `version: ${String(PROJECT_VERSION)}`,
        "project:",
        "  name: X",
        "  app:",
        ...app.split("\n").map((l) => "    " + l),
        "windows: []",
      ].join("\n");
    expect(() => parseProject(bad("scheme: 9lives"))).toThrow("is not a URL scheme");
    expect(() => parseProject(bad("launch: sideways"))).toThrow("raise or new-window");
    expect(() => parseProject(bad("kind: widget"))).toThrow("determined by the default Run Target");
    expect(() => parseAppSpec({ kind: "widget" })).toThrow("app, terminal, wallpaper, saver");
    expect(parseAppSpec({ kind: "saver" }).kind).toBe("saver");
    // An app says nothing; a visual says what it is.
    expect(appSpecRecord(DEFAULT_APP_SPEC)).toBeNull();
    expect(appSpecRecord({ ...DEFAULT_APP_SPEC, kind: "wallpaper" })).toEqual({
      kind: "wallpaper",
    });
    const doc = parseAppSpec({ document: { form: "f_1", label: "Notes", type: "note" } }).document;
    expect(appSpecProblem({ ...DEFAULT_APP_SPEC, kind: "wallpaper", document: doc })).toContain(
      "Type must be App",
    );
    expect(() => parseProject(bad("opens: note"))).toThrow("list of strings");
    expect(appSpecProblem({ ...DEFAULT_APP_SPEC, openExts: [".txt"] })).toContain("extension");
    expect(splitExts(".txt, md")).toEqual(["txt", "md"]);
    expect(splitList("a, b a")).toEqual(["a", "b"]);
  });

  test("retired game run targets open in windows", () => {
    const spec = parseAppSpec({ kind: "game", pointer: "desktop" });
    expect(spec.kind).toBe("app");
    expect(appSpecRecord(spec)).toBeNull();
  });

  test("entries: one project registered as several apps (a twin's wallpaper and window)", () => {
    const entries = [
      { id: "twin", label: "Twin", kind: "wallpaper", category: "wallpaper", startup: "f_desk" },
      { id: "twin-app", label: "Twin", kind: "app", category: "game-beta", startup: "f_win" },
    ];
    const spec = parseAppSpec({ entries });
    expect(spec.entries).toEqual(entries as unknown as typeof spec.entries);
    expect(appSpecRecord(spec)).toEqual({ entries });
    expect(DEFAULT_APP_SPEC.entries).toEqual([]);
    expect(appSpecProblem({ ...spec, entries: [spec.entries[0], spec.entries[0]] })).toBe(
      'Two entries are registered as "twin".',
    );
    expect(appSpecProblem({ ...spec, entries: [{ ...spec.entries[0], id: "Twin App" }] })).toBe(
      '"Twin App" is not an app id (lowercase letters, digits and -).',
    );
    expect(() => parseAppSpec({ entries: [{ ...entries[0], kind: "widget" }] })).toThrow(
      "project.app.entries[0].kind must be one of app, terminal, wallpaper, saver.",
    );
  });

  test("projectFromRead never turns a failed read into a blank project", () => {
    expect(projectFromRead({ ok: false, error: new Error("disk gone") })).toEqual({
      ok: false,
      message: "disk gone",
    });
    const empty = projectFromRead({ ok: true, text: "" });
    expect(empty.ok && empty.project).toEqual(blankProject());
  });
});

describe("forms and modules", () => {
  test("add picks free names across the whole project", () => {
    let p = twoForms();
    expect(p.forms.map((f) => f.doc.form.name)).toEqual(["Window1", "Window2"]);
    expect(p.forms[1].doc.code).toBe(
      `import "gui/toolkit" for Window\n\nclass Window2 is Window {\n}\n`,
    );
    expect(p.modules.map((m) => m.name)).toEqual(["Module1"]);
    expect(p.modules[0].code).toBe("class Module1 {\n}\n");
    p = renameModule(p, "m_1", "Window3");
    expect(addForm(p, "f_4").project.forms[2].doc.form.name).toBe("Window4");
  });

  test("removing the startup form moves the startup", () => {
    const p = twoForms();
    expect(removeForm(p, "f_1").project.startup).toBe("f_2");
    expect(removeForm(removeForm(p, "f_1"), "f_2").project.startup).toBe(STARTUP_MAIN);
    expect(removeForm(p, "f_2").project.startup).toBe("f_1");
    expect(removeModule(p, "m_1").modules).toEqual([]);
    expect(removeModule(p, "m_x")).toBe(p);
    const withTargets = {
      ...p,
      project: {
        ...p.project,
        app: {
          ...p.project.app,
          entries: [
            {
              id: "desk",
              label: "Desk",
              kind: "wallpaper" as const,
              category: "wallpaper",
              startup: "f_1",
            },
            {
              id: "window",
              label: "Window",
              kind: "app" as const,
              category: "hidden",
              startup: "f_2",
            },
          ],
        },
      },
    };
    expect(removeForm(withTargets, "f_1").project.app.entries.map((entry) => entry.id)).toEqual([
      "window",
    ]);
  });

  test("renaming a module renames its class line; class names are project-wide", () => {
    const p = twoForms();
    const renamed = renameModule(p, "m_1", "Store");
    expect(renamed.modules[0].code).toBe("class Store {\n}\n");
    expect(validateModuleName(p, "m_1", "button1")).toMatch(/capital letter/);
    expect(validateModuleName(p, "m_1", "Window2")).toMatch(/the form Window2/);
    expect(validateModuleName(p, "m_1", "Dialog")).toMatch(/already a name in Wren/);
    expect(validateModuleName(p, "m_1", "store")).toMatch(/capital letter/);
    expect(validateModuleName(p, "m_1", "Mail", new Set(["Mail"]))).toMatch(/scripting class/);
    expect(() => renameModule(p, "m_1", "Window1")).toThrow(/the form Window1/);
  });

  test("projectNames leaves out the owner's own names", () => {
    const p = twoForms();
    const forWindow1 = projectNames(p, "f_1");
    expect(forWindow1.has("Window1")).toBe(false);
    expect(forWindow1.has("button1")).toBe(false);
    expect(forWindow1.get("Window2")).toBe("the form Window2");
    expect(forWindow1.get("Module1")).toBe("the module Module1");
    // Controls belong to their form (M2): not project names.
    expect(projectNames(p).has("button1")).toBe(false);
  });

  test("edits keep untouched entries by identity", () => {
    const p = twoForms();
    const next = setModuleCode(p, "m_1", "class Module1 { static x { 1 } }\n");
    expect(next.forms).toBe(p.forms);
    expect(setModuleCode(p, "m_1", p.modules[0].code)).toBe(p);
    expect(replaceForm(p, "f_1", p.forms[0].doc)).toBe(p);
    expect(setProjectInfo(p, { name: "" })).toBe(p);
  });

  test("hasMainRun wants class Main with a static run()", () => {
    let p = twoForms();
    expect(hasMainRun(p)).toBe(false);
    p = setModuleCode(p, "m_1", "class Main {\n  static run() {\n  }\n}\n");
    expect(hasMainRun(p)).toBe(true);
    p = setModuleCode(p, "m_1", "class Main {\n  run() {\n  }\n}\n");
    expect(hasMainRun(p)).toBe(false);
    expect(startupLabel(setProjectInfo(p, { startup: STARTUP_MAIN }))).toBe("Main.run()");
    expect(startupLabel(p)).toBe("Window1");
  });
});

describe("one compile for the project", () => {
  test("modules first, then forms; lines map back to each unit", () => {
    let p = twoForms();
    p = setModuleCode(p, "m_1", "class Module1 {\n  static x { 1 }\n}");
    const { source, units, prefixLines } = projectSource(p);
    // The forms' generated base classes come first (prefixLines of them),
    // so a form's tray and bound rows can name a module's class.
    const n = prefixLines;
    expect(n).toBeGreaterThan(0);
    expect(source.split("\n")[0]).toBe("class Window1__Window_ is Window {");
    expect(units.map((u) => [u.name, u.startLine, u.lineCount])).toEqual([
      ["Module1", n + 1, 3],
      ["Window1", n + 4, 4],
      ["Window2", n + 8, 4],
    ]);
    expect(source.split("\n")[n + 5]).toBe("class Window1 is Window {");
    expect(locateLine(units, n + 2)).toEqual({ unit: units[0], line: 2 });
    expect(locateLine(units, n + 5)).toEqual({ unit: units[1], line: 2 });
    expect(locateLine(units, n + 8)).toEqual({ unit: units[2], line: 1 });
    // Past the end (an unterminated string): the last unit's last line.
    expect(locateLine(units, 999)).toEqual({ unit: units[2], line: 4 });
    // A generated line before the first unit belongs to no unit.
    expect(locateLine(units, n)).toBeNull();
    expect(locateLine(units, 0)).toBeNull();
  });
});

describe("shared handlers in the file", () => {
  test("a control's handlers round-trip; a control with none writes none", () => {
    const p = twoForms();
    const q = replaceForm(
      p,
      "f_1",
      setHandler(BUILTIN_CONTROLS, p.forms[0].doc, ["c_a"], "Click", "digitClick"),
    );
    const text = serializeProject(q);
    expect(readFile(text).windows[0].controls[0].handlers).toEqual({ Click: "digitClick" });
    expect(parseProject(text)).toEqual(q);
    expect(serializeProject(p)).not.toContain('"handlers"');
  });
});

test("a code-only project: no forms, Main.run() the startup, round-trips and compiles", () => {
  const p = codeOnlyProject();
  expect(p.forms).toEqual([]);
  expect(p.project.startup).toBe(STARTUP_MAIN);
  expect(p.project.app.entries[0]?.startup).toBe(STARTUP_MAIN);
  expect(hasMainRun(p)).toBe(true);
  expect(parseProject(serializeProject(p))).toEqual(p);
  expect(projectSource(p).source).toContain("class Main {");
});

test("a new terminal project is a code-only command with a persisted app type", () => {
  const project = terminalProject();
  expect(project.forms).toEqual([]);
  expect(project.project.startup).toBe(STARTUP_MAIN);
  expect(project.project.app.kind).toBe("terminal");
  expect(project.project.app.entries[0]?.kind).toBe("terminal");
  expect(project.modules[0]?.code).toContain("Terminal.readLine()");
  expect(parseProject(serializeProject(project))).toEqual(project);
});

test("a form app starter has one form and a matching run target", () => {
  const project = formAppProject();
  expect(project.project.app.entries[0]?.startup).toBe(project.forms[0]?.id);
  expect(parseProject(serializeProject(project))).toEqual(project);
});

describe("UserControls (F15.2)", () => {
  test("round-trip; left out when there are none; names are project-wide", async () => {
    const pm = await import("./project-model.ts");
    const { blankForm, renameForm, setFormProp } = await import("./form-model.ts");
    const plain = pm.blankProject();
    expect(pm.serializeProject(plain)).not.toContain("userControls");
    const surface = setFormProp(
      setFormProp(renameForm(blankForm(), "Rating"), "width", 160),
      "height",
      40,
    );
    const p = {
      ...plain,
      userControls: [{ id: "u_1", doc: { ...surface, code: pm.userControlCode("Rating") } }],
    };
    const text = pm.serializeProject(p);
    expect(text).toContain("userControls:");
    const back = pm.parseProject(text);
    expect(back.userControls.map((u) => [u.id, u.doc.form.name, u.doc.code])).toEqual([
      ["u_1", "Rating", "class Rating is UserControl {\n}\n"],
    ]);
    expect(pm.serializeProject(back)).toBe(text);
    expect(pm.projectNames(back).get("Rating")).toBe("the UserControl Rating");
    expect(pm.projectSource(back).units.map((u) => u.kind)).toEqual(["usercontrol", "form"]);
    // A UserControl may not share a name with a form.
    expect(() => pm.parseProject(text.replace("name: Rating", "name: Window1"))).toThrow(
      /are named "Window1"/,
    );
  });

  test("the file keeps a surface's own spec: no Text, commands or window switches", async () => {
    const pm = await import("./project-model.ts");
    const { project, id } = pm.addUserControl(pm.blankProject());
    expect(project.userControls.map((u) => [u.id, u.doc.form.name])).toEqual([
      [id, "UserControl1"],
    ]);
    const text = pm.serializeProject(project);
    const section = text.slice(text.indexOf("userControls:"));
    expect(section).toContain(
      "    control:\n      name: UserControl1\n      width: 160\n      height: 40\n",
    );
    expect(section).not.toContain("commands");
    expect(section).not.toContain("text:");
    // A surface may be smaller than a form (FORM_MIN is 100x60).
    const small = pm.parseProject(text.replace("height: 40", "height: 20"));
    expect(small.userControls[0].doc.form.height).toBe(20);
    expect(pm.removeUserControl(project, id).userControls).toEqual([]);
  });

  test("forwarded properties and raised events round-trip in the control record (F15.3)", async () => {
    const pm = await import("./project-model.ts");
    const { setFormProp } = await import("./form-model.ts");
    const { project, id } = pm.addUserControl(pm.blankProject());
    const unit = project.userControls[0];
    let doc = setFormProp(unit.doc, "exposed", [
      { name: "color", control: "c_score", prop: "foreground" },
    ]);
    doc = setFormProp(doc, "raises", [
      { name: "Changed", params: [{ name: "value", type: "num" }] },
      { name: "Cleared", params: [] },
    ]);
    const p = { ...project, userControls: [{ id, doc }] };
    const text = pm.serializeProject(p);
    expect(text).toContain(
      "    control:\n      name: UserControl1\n      width: 160\n      height: 40\n      exposed:\n",
    );
    const back = pm.parseProject(text).userControls[0].doc.form;
    expect(back.exposed).toEqual([{ name: "color", control: "c_score", prop: "foreground" }]);
    expect(back.raises).toEqual([
      { name: "Changed", params: [{ name: "value", type: "num" }] },
      { name: "Cleared", params: [] },
    ]);
    expect(pm.serializeProject(pm.parseProject(text))).toBe(text);
    expect(() => pm.parseProject(text.replace("name: Changed", "name: changed"))).toThrow(
      /not an event name/,
    );
  });

  test("a UserControl placed inside itself, directly or through another", async () => {
    const pm = await import("./project-model.ts");
    const place = (type: string, id: string) => ({
      id,
      type,
      name: id,
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      tabIndex: 0,
      props: {},
    });
    const a = pm.addUserControl(pm.blankProject(), "u_a");
    const ab = pm.addUserControl(a.project, "u_b").project;
    const named = (p: typeof ab, id: string, controls: ReturnType<typeof place>[]) => ({
      ...p,
      userControls: p.userControls.map((u) =>
        u.id === id ? { ...u, doc: { ...u.doc, controls: [...u.doc.controls, ...controls] } } : u,
      ),
    });
    const [nameA, nameB] = ab.userControls.map((u) => u.doc.form.name);
    expect(pm.selfPlacingUserControl(ab)).toBeNull();
    // A places B: fine; B cannot then be given A.
    const aHoldsB = named(ab, "u_a", [place(nameB, "c_b")]);
    expect(pm.selfPlacingUserControl(aHoldsB)).toBeNull();
    expect([...pm.userControlsPlacing(aHoldsB, "u_b")].sort()).toEqual(["u_a", "u_b"]);
    expect(pm.selfPlacingUserControl(named(aHoldsB, "u_b", [place(nameA, "c_a")]))?.id).toBe("u_a");
    expect(pm.selfPlacingUserControl(named(ab, "u_a", [place(nameA, "c_self")]))?.id).toBe("u_a");
  });
});

describe("project.typing (T8b, § 5.3)", () => {
  test("round-trips when set, and a Standard project writes nothing", () => {
    const plain = blankProject();
    expect(serializeProject(plain)).not.toContain("typing");
    const strict = setProjectInfo(plain, { typing: "strict" });
    expect(parseProject(serializeProject(strict)).project.typing).toBe("strict");
    expect(setProjectInfo(strict, { typing: "strict" })).toBe(strict);
    expect(serializeProject(setProjectInfo(strict, { typing: "standard" }))).not.toContain(
      "typing",
    );
  });
});

describe("project.checkTypes (T11, § 5.4)", () => {
  test("round-trips when on, and an unchecked project writes nothing", () => {
    const plain = blankProject();
    expect(serializeProject(plain)).not.toContain("checkTypes");
    const checked = setProjectInfo(plain, { checkTypes: true });
    expect(parseProject(serializeProject(checked)).project.checkTypes).toBe(true);
    expect(setProjectInfo(checked, { checkTypes: true })).toBe(checked);
    expect(serializeProject(setProjectInfo(checked, { checkTypes: false }))).not.toContain(
      "checkTypes",
    );
  });
});

describe("Records (F16 § 3)", () => {
  const todo = {
    id: "r_todo",
    name: "Todo",
    fields: [
      { name: "text", type: "String" },
      { name: "done", type: "Bool", default: "false" },
    ],
    rules: [{ when: 'text.value.trim() != ""', message: "A todo needs text." }],
  };

  test("a project with none writes no records key; with one, it round-trips", () => {
    const plain = pm.blankProject();
    expect(pm.serializeProject(plain)).not.toContain("records");
    const withRecord = { ...plain, records: [todo] };
    const text = pm.serializeProject(withRecord);
    expect(text).toContain("records:");
    expect(pm.parseProject(text).records).toEqual([todo]);
    expect(pm.serializeProject(pm.parseProject(text))).toBe(text);
  });

  test("add, rename, set and remove; a Record's name and its Data shape are project names", () => {
    const { project: p, id } = pm.addRecord(pm.blankProject());
    expect(pm.recordById(p, id)?.name).toBe("Record1");
    const named = pm.renameRecord(p, id, "Todo");
    expect(pm.recordById(named, id)?.name).toBe("Todo");
    expect(pm.projectNames(named).get("Todo")).toBe("the Record Todo");
    expect(pm.projectNames(named).get("TodoData")).toContain("plain shape");
    expect(() => pm.renameRecord(named, id, "Window1")).toThrow(/already the form Window1/);
    expect(() => pm.renameRecord(named, id, "todo")).toThrow(/capital letter/);
    expect(() => pm.renameRecord(named, id, "ItemData")).toThrow(/ends in Data/);
    // A module may not take the Record's Data name either.
    expect(pm.validateModuleName(named, "m_x", "TodoData")).toMatch(/plain shape/);
    const spec = pm.setRecordSpec(named, id, todo.fields, todo.rules);
    expect(pm.recordById(spec, id)).toEqual({ ...todo, id });
    expect(pm.removeRecord(spec, id).records).toEqual([]);
    expect(pm.removeRecord(spec, "nope")).toBe(spec);
  });

  test("two Records with one name, or a Record named like a form, is a file Wrench never wrote", () => {
    const p = { ...pm.blankProject(), records: [todo, { ...todo, id: "r_2" }] };
    expect(() => pm.parseProject(pm.serializeProject(p))).toThrow(/are named "Todo"/);
    const clash = { ...pm.blankProject(), records: [{ ...todo, name: "Window1" }] };
    expect(() => pm.parseProject(pm.serializeProject(clash))).toThrow(/are named "Window1"/);
  });
});

describe("tests section", () => {
  test("a new project has no tests; addTest adds a starter file named Test1 and round-trips", () => {
    const p = blankProject();
    expect(p.tests).toEqual([]);
    const { project, id } = addTest(p);
    expect(id.startsWith("t_")).toBe(true);
    expect(project.tests[0]).toMatchObject({ id, name: "Test1" });
    expect(project.tests[0].code).toContain('import "wren-testie/testie" for Testie, Expect');
    expect(project.tests[0].code).toContain('import "system/testing" for TestRun, Fake');
    const text = serializeProject(project);
    expect(text).toContain("\ntests:\n  - id: " + id);
    expect(parseProject(text)).toEqual(project);
    // An empty section is left out of the file.
    expect(serializeProject(p)).not.toContain("tests:");
  });
  test("test names share the project's class namespace; rename follows the class line", () => {
    const { project, id } = addTest(blankProject());
    expect(() => renameTest(project, id, "Window1")).toThrow();
    const renamed = renameTest(setTestCode(project, id, "class Test1 {\n}\n"), id, "ScoreTest");
    expect(renamed.tests[0]).toMatchObject({ name: "ScoreTest", code: "class ScoreTest {\n}\n" });
    expect(removeTest(renamed, id).tests).toEqual([]);
  });
  test("the project format is 14; a version 13 file is refused", () => {
    expect(PROJECT_VERSION).toBe(14);
    expect(() => parseProject("version: 13\nproject: {}\nforms: []\n")).toThrow(WRONG_VERSION);
  });
  test("projectSource leaves tests out: they compile only in a test VM", () => {
    const { project, id } = addTest(blankProject());
    const code = project.tests[0].code;
    const src = projectSource(project);
    expect(src.units.map((u) => u.id)).not.toContain(id);
    expect(src.source).not.toContain(code);
    expect(src.source).not.toContain("Testie");
  });
  test("shareProject keeps an unchanged test's identity", () => {
    const { project } = addTest(blankProject());
    const copy = parseProject(serializeProject(project));
    expect(shareProject(project, copy)).toBe(project);
  });
  test("withoutTests drops tests and snapshot resources for a made app, leaving the input alone", () => {
    const { project } = addTest(blankProject());
    const withRes: ProjectDoc = {
      ...project,
      resources: [
        { name: "help.md", text: "# Help" },
        { name: "snapshots/board.png", base64: "AAAA" },
      ],
    };
    const made = withoutTests(withRes);
    expect(made.tests).toEqual([]);
    expect(made.resources?.map((r) => r.name)).toEqual(["help.md"]);
    expect(withRes.tests).toHaveLength(1);
    expect(withRes.resources).toHaveLength(2);
    expect(serializeProject(made)).not.toContain("tests:");
  });
  test("isResourceName: relative paths, the rule parseProjectResources applies", () => {
    for (const ok of ["help.md", "snapshots/empty board.png", "a/b/c.txt"])
      expect(pm.isResourceName(ok)).toBe(true);
    for (const bad of ["", "/a.png", "a//b", "../a.png", "a/./b", "a\\b.png", "snapshots/"])
      expect(pm.isResourceName(bad)).toBe(false);
    expect(pm.SNAPSHOT_PREFIX).toBe("snapshots/");
  });
});
