import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { prepareProgram, type ProgramPreparationOptions } from "./program-source.ts";
import {
  STARTUP_MAIN,
  addModule,
  addForm,
  addUserControl,
  blankProject,
  codeOnlyProject,
  documentProject,
  locateLine,
  projectSource,
  replaceForm,
  serializeProject,
  setModuleCode,
  type ProjectDoc,
} from "./project-model.ts";
import { addControl, setCode, withMobileOverrides } from "./form-model.ts";
import {
  bootSource,
  documentsSource,
  documentsStartSource,
  preludeForms,
  preludeSource,
  runnableFormCode,
  runnableUserControlCode,
  startSource,
  verbsSource,
} from "./prelude.ts";
import { locateLibraryLine } from "./libraries.ts";
import { createTestVM } from "../test-vm.ts";

async function prepared(project: ProjectDoc, options: Partial<ProgramPreparationOptions> = {}) {
  const result = await prepareProgram(project, {
    readLibrary: () => promiseFrom(() => null),
    ...options,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problem));
  return result.program;
}

function richProject(): ProjectDoc {
  let p = addUserControl(blankProject(), "u_card").project;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      strictFixture(p.forms[0], "expected p.forms[0]").doc,
      `import "gui/toolkit" for Window
// keep this comment's line
class Window1 is Window {
  construct new() {}
  hello() { System.print("hello") }
}
`,
    ),
  );
  const added = addModule(p, "m_verbs");
  return setModuleCode(
    added.project,
    added.id,
    `class Verbs {
  static hello(args) { args }
}
class Exports {
  static text(value) { value }
  static ignored { "no value argument" }
}
`,
  );
}

test("preparation keeps the existing builders' exact source, units, prelude and boot", async () => {
  const project = richProject();
  const presentation = { run: "run:probe", placeKey: "place", rowsDebug: true, mobile: true };
  const p = await prepared(project, { presentation });
  // Characterize against the common builders used before this extraction,
  // including comments, newlines and the generated prefix before user lines.
  const expected = projectSource({
    ...project,
    forms: project.forms.map((f) => ({
      ...f,
      doc: {
        ...f.doc,
        code: strictFixture(
          runnableFormCode(f.doc.code, f.doc.form.name),
          "expected runnableFormCode(f.doc.code, f.doc.form.name)",
        ),
      },
    })),
    userControls: project.userControls.map((u) => ({
      ...u,
      doc: {
        ...u.doc,
        code: strictFixture(
          runnableUserControlCode(u.doc.code, u.doc.form.name),
          "expected runnableUserControlCode(u.doc.code, u.doc.form.name)",
        ),
      },
    })),
  });
  expect(p.source).toEqual(expected);
  expect(p.prelude).toBe(
    preludeSource(
      preludeForms(project.forms.map((f) => ({ ...f, doc: withMobileOverrides(f.doc) }))),
      preludeForms(project.userControls.map((u) => ({ ...u, doc: withMobileOverrides(u.doc) }))),
      project.records,
      { ...presentation, closeToTray: project.project.app.closeToTray },
    ),
  );
  expect(p.forms).toEqual([{ id: "f_1", name: "Window1", userConstructor: true }]);
  expect(p.userControls).toEqual([{ id: "u_card", name: "UserControl1", userConstructor: false }]);
  expect(p.boot).toBe(
    bootSource(p.forms, p.userControls, [{ id: "u_card", name: "UserControl1" }]),
  );
  expect(p.answers).toBe(
    verbsSource([{ name: "hello", takesArgs: true }], [{ name: "text", takesArgs: true }]),
  );
  expect(p.startup).toEqual({ form: "f_1", source: startSource({ form: "f_1" }), followup: "" });
  expect(p.documents).toBe("");
  const line = p.source.source.split("\n").findIndex((l) => l.includes("keep this comment")) + 1;
  expect(locateLine(p.source.units, line)).toMatchObject({ unit: { id: "f_1" }, line: 2 });
});

test("a view-only document app's kind is told the app's extensions, never a file type", async () => {
  const base = documentProject();
  const spec = strictFixture(base.project.app.document, "expected base.project.app.document");
  const project: ProjectDoc = {
    ...base,
    project: {
      ...base.project,
      app: {
        ...base.project.app,
        openExts: ["zip"],
        openWithExts: ["iso"],
        document: { ...spec, content: "view", type: "" },
      },
    },
  };
  const { documents, startup } = await prepared(project);
  expect(documents).toContain('"content": "view"');
  expect(documents).toContain('"exts": ["zip", "iso"]');
  expect(documents).not.toContain('"type"');
  expect(startup.source).toBe(documentsStartSource(true));
});

test("document startup, an explicit form and a preview retain distinct stages", async () => {
  const project = documentProject();
  const app = await prepared(project);
  const explicit = await prepared(project, { start: { kind: "form", id: "f_1" } });
  const preview = await prepared(project, { start: { kind: "preview", id: "f_1" } });
  expect(app.documents).toBe(
    documentsSource(
      strictFixture(project.project.app.document, "expected project.project.app.document"),
      "f_1",
      project.project.app.scheme,
    ),
  );
  expect(app.startup.source).toBe(documentsStartSource(true));
  expect(explicit.startup.source).toBe(startSource({ form: "f_1" }));
  expect(preview.startup.source).toBe(startSource({ form: "f_1" }, true));
  expect(app.startup.followup).toBe("");
  expect(explicit.startup.followup).toBe("");
  expect(preview.startup.followup).toBe("");
  const extra = addForm(project, "f_launcher").project;
  const launcher = { ...extra, project: { ...extra.project, startup: "f_launcher" } };
  const launched = await prepared(launcher);
  expect(launched.startup.source).toBe(startSource({ form: "f_launcher" }));
  expect(launched.startup.followup).toBe(documentsStartSource(false));
  expect(
    (await prepared(launcher, { start: { kind: "form", id: "f_launcher" } })).startup.followup,
  ).toBe("");
  expect(preview.boot).toBe(app.boot);
  expect(preview.source).toEqual(app.source);
});

for (const thread of ["main", "worker"] as const)
  test(`prepared library source retains runtime error attribution (${thread})`, async () => {
    const lib = setModuleCode(
      codeOnlyProject("m_library"),
      "m_library",
      `// library line one
class Trouble {
  static fail() { Fiber.abort("source-probe") }
}
`,
    );
    const project = setModuleCode(
      codeOnlyProject(),
      "m_main",
      `import "trouble.wrench" for Trouble
class Main {
  static run() { Trouble.fail() }
}
`,
    );
    const p = await prepared(project, {
      file: "/P/main.wrench",
      readLibrary: (path) =>
        promiseFrom(() => (path === "/P/trouble.wrench" ? serializeProject(lib) : null)),
    });
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: p.prelude,
      modules: p.resolved.modules,
      mainPath: "/P/main.wrench",
    });
    try {
      expect(await vm.interpret(p.source.source)).toBe(0);
      expect(await vm.interpret(p.boot, { library: true })).toBe(0);
      expect(await vm.interpret(p.startup.source, { library: true })).toBe(2);
      expect(
        vm
          .errors()
          .filter((e) => e.type === 1)
          .map((e) => e.message),
      ).toEqual(["source-probe"]);
      const libraryFrame = strictFixture(
        vm.errors().find((e) => e.type === 2 && e.module === "/P/trouble.wrench"),
        'expected vm\n        .errors()\n        .find((e) => e.type === 2 && e.module === "/P/trouble.wrench")',
      );
      expect(
        locateLibraryLine(
          strictFixture(
            p.resolved.libraries.get(libraryFrame.module),
            "expected p.resolved.libraries.get(libraryFrame.module)",
          ),
          libraryFrame.line,
        ),
      ).toMatchObject({ moduleId: "m_library", line: 3 });
      const mainFrame = strictFixture(
        vm.errors().find((e) => e.type === 2 && e.module === "main" && e.message === "run()"),
        'expected vm\n        .errors()\n        .find((e) => e.type === 2 && e.module === "main" && e.message === "run()")',
      );
      expect(locateLine(p.source.units, mainFrame.line)).toMatchObject({
        unit: { id: "m_main" },
        line: 3,
      });
    } finally {
      await vm.dispose();
    }
  });

test("pre-VM class problems retain their unit and declared line", async () => {
  for (const [code, line, message] of [
    ["// no form\nclass Other {}", undefined, "code has no class Window1"],
    ["// wrong base\nclass Window1 {}", 2, "class must be declared"],
  ] as const) {
    const base = blankProject();
    const result = await prepareProgram(
      replaceForm(
        base,
        "f_1",
        setCode(strictFixture(base.forms[0], "expected base.forms[0]").doc, code),
      ),
      {
        readLibrary: () => {
          return promiseFrom(() => {
            throw new Error("must not read");
          });
        },
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok || result.problem.kind !== "project") throw new Error("expected project problem");
    expect(result.problem.unit).toBe("f_1");
    expect(result.problem.line).toBe(line);
    expect(result.problem.message).toContain(message);
  }
  const project = addUserControl(blankProject(), "u_bad").project;
  const result = await prepareProgram(
    {
      ...project,
      userControls: project.userControls.map((u) => ({
        ...u,
        doc: setCode(u.doc, "// wrong base\nclass UserControl1 {}"),
      })),
    },
    { readLibrary: () => promiseFrom(() => null) },
  );
  expect(result).toMatchObject({ ok: false, problem: { kind: "project", unit: "u_bad", line: 2 } });
});

test("an explicit preview ignores a missing application Main but still rejects recursive controls", async () => {
  const base = blankProject();
  const project = { ...base, project: { ...base.project, startup: STARTUP_MAIN } };
  const missing = await prepareProgram(project, { readLibrary: () => promiseFrom(() => null) });
  expect(missing).toMatchObject({ ok: false, problem: { kind: "project" } });
  if (missing.ok || missing.problem.kind !== "project") throw new Error("expected Main problem");
  expect(missing.problem.message).toContain("no module declares `class Main`");
  expect((await prepared(project, { start: { kind: "preview", id: "f_1" } })).startup.form).toBe(
    "f_1",
  );
  const recursive = addUserControl(base, "u_self").project;
  const unit = strictFixture(recursive.userControls[0], "expected recursive.userControls[0]");
  const result = await prepareProgram(
    {
      ...recursive,
      userControls: [
        { ...unit, doc: addControl(unit.doc, unit.doc.form.name, { rect: { x: 0, y: 0 } }).doc },
      ],
    },
    {
      readLibrary: () => {
        return promiseFrom(() => {
          throw new Error("must not read");
        });
      },
    },
  );
  expect(result).toMatchObject({ ok: false, problem: { kind: "project", unit: "u_self" } });
});

test("a failed library read retains the import's own unit, line and library title", async () => {
  const library = setModuleCode(
    codeOnlyProject("m_library"),
    "m_library",
    '// line one\nimport "missing.wrench" for Missing\nclass Library {}',
  );
  const project = setModuleCode(
    codeOnlyProject(),
    "m_main",
    'import "library.wrench" for Library\nclass Main { static run() {} }',
  );
  const result = await prepareProgram(project, {
    file: "/P/main.wrench",
    readLibrary: (path) =>
      promiseFrom(() => (path === "/P/library.wrench" ? serializeProject(library) : null)),
  });
  expect(result).toMatchObject({
    ok: false,
    problem: {
      kind: "library",
      problems: [{ from: "/P/library.wrench", unit: "m_library", line: 2 }],
    },
  });
});
