import { propertyAt } from "../../std/record.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  libraryImports,
  locateLibraryLine,
  resolveLibraries,
  snapshotLibraries,
  type LibraryReader,
} from "./libraries.ts";
import {
  addModule,
  blankProject,
  serializeProject,
  setModuleCode,
  type ProjectDoc,
} from "./project-model.ts";
import { setCode } from "./form-model.ts";

/** A project of code modules only. */
function lib(...modules: string[]): ProjectDoc {
  let p: ProjectDoc = { ...blankProject(), forms: [] };
  for (const code of modules) {
    const added = addModule(p);
    p = setModuleCode(added.project, added.id, code);
  }
  return p;
}

/** A one-form program whose form code is `code`. */
function program(code: string): ProjectDoc {
  const p = blankProject("f_main");
  return {
    ...p,
    forms: p.forms.map((f) => ({ ...f, doc: setCode(f.doc, code) })),
  };
}

function reader(files: Record<string, ProjectDoc | string>): LibraryReader & { reads: string[] } {
  const reads: string[] = [];
  const read = (path: string) => {
    return fixturePromise(() => {
      reads.push(path);
      const f = propertyAt(files, path);
      if (f === undefined) return null;
      return typeof f === "string" ? f : serializeProject(f);
    });
  };
  return Object.assign(read, { reads });
}

describe("libraryImports", () => {
  test("only .wrench imports, with their names and spans", () => {
    const code = [
      'import "std/json" for JSON',
      'import "Contacts.wrench" for Contacts, AddressCard as Card',
      "var x = 1",
      'import "/Home/Lib/Util.WRENCH"',
    ].join("\n");
    const imports = libraryImports(code);
    expect(imports.map((i) => [i.name, i.names, i.line])).toEqual([
      ["Contacts.wrench", ["Contacts", "AddressCard"], 2],
      ["/Home/Lib/Util.WRENCH", [], 4],
    ]);
    const first = imports[0];
    expect(code.slice(first.start, first.end)).toBe('"Contacts.wrench"');
  });
});

describe("resolveLibraries", () => {
  test("relative paths resolve from the importing file; imports of imports load once", async () => {
    const names = lib('class Names {\n  static all { ["Ada"] }\n}');
    const contacts = lib(
      'import "util/names.wrench" for Names\nclass Contacts {\n  static all { Names.all }\n}',
    );
    const read = reader({
      "/Home/Lib/contacts.wrench": contacts,
      "/Home/Lib/util/names.wrench": names,
    });
    const main = program(
      'import "../Lib/contacts.wrench" for Contacts\nimport "/Home/Lib/util/names.wrench" for Names',
    );
    const resolved = await resolveLibraries(main, "/Home/Apps/app.wrench", read);
    expect(resolved.problems).toEqual([]);
    expect([...resolved.libraries.keys()].sort()).toEqual([
      "/Home/Lib/contacts.wrench",
      "/Home/Lib/util/names.wrench",
    ]);
    expect(read.reads.filter((p) => p.endsWith("names.wrench"))).toHaveLength(1);
    expect(resolved.modules["/Home/Lib/contacts.wrench"]).toContain("class Contacts");
    expect(
      requireFixture(
        resolved.libraries.get("/Home/Lib/contacts.wrench"),
        'libraries.test.ts:87: expected resolved.libraries.get("/Home/Lib/contacts.wrench")',
      ).classes,
    ).toEqual(["Contacts"]);
  });

  test("a library's forms are not exported", async () => {
    const withForm = { ...lib("class Store {}"), forms: program("class Try {}").forms };
    const resolved = await resolveLibraries(
      program('import "/L/s.wrench" for Store'),
      "/A/a.wrench",
      reader({ "/L/s.wrench": withForm }),
    );
    expect(resolved.problems).toEqual([]);
    expect(resolved.modules["/L/s.wrench"]).not.toContain("Try");
  });

  test("problems name the import: missing, not a project, missing name, itself", async () => {
    const main = program(
      [
        'import "/L/gone.wrench" for X',
        'import "/L/junk.wrench" for Y',
        'import "/L/ok.wrench" for Ok, Nope',
        'import "a.wrench" for Me',
      ].join("\n"),
    );
    const resolved = await resolveLibraries(
      main,
      "/A/a.wrench",
      reader({ "/L/junk.wrench": "version: 8\nforms: [", "/L/ok.wrench": lib("class Ok {}") }),
    );
    expect(resolved.problems.map((p) => [p.from, p.unit, p.line])).toEqual([
      [null, "f_main", 1],
      [null, "f_main", 2],
      [null, "f_main", 3],
      [null, "f_main", 4],
    ]);
    const messages = resolved.problems.map((p) => p.message);
    expect(messages[0]).toBe("There is no project at /L/gone.wrench.");
    expect(messages[1]).toStartWith("/L/junk.wrench is not a Wrench project");
    // A library without a project name goes by its file name.
    expect(messages[2]).toBe("ok has no Nope: it exports Ok.");
    expect(messages[3]).toBe("A project cannot import itself.");
    // What could be read still resolves.
    expect(Object.keys(resolved.modules)).toEqual(["/L/ok.wrench"]);
  });

  test("a cycle between libraries reads each once and ends", async () => {
    const a = lib('import "b.wrench" for B\nclass A {}');
    const b = lib('import "a.wrench" for A\nclass B {}');
    const read = reader({ "/L/a.wrench": a, "/L/b.wrench": b });
    const resolved = await resolveLibraries(
      program('import "/L/a.wrench" for A'),
      "/P/p.wrench",
      read,
    );
    expect(resolved.problems).toEqual([]);
    expect(read.reads.sort()).toEqual(["/L/a.wrench", "/L/b.wrench"]);
    // Only what the program itself imports is direct.
    expect(resolved.direct).toEqual(["/L/a.wrench"]);
  });
});

test("locateLibraryLine: a line of the library source is its module's line", async () => {
  const two = lib("class One {}", "// two\nclass Two {\n  static x { 1 }\n}");
  const resolved = await resolveLibraries(
    program('import "/L/two.wrench" for Two'),
    "/P/p.wrench",
    reader({ "/L/two.wrench": two }),
  );
  const library = requireFixture(
    resolved.libraries.get("/L/two.wrench"),
    'libraries.test.ts:154: expected resolved.libraries.get("/L/two.wrench")',
  );
  const lines = library.source.split("\n");
  const at = lines.findIndex((l) => l.includes("static x")) + 1;
  const module = two.modules[1];
  expect(locateLibraryLine(library, at)).toEqual({
    module: module.name,
    moduleId: module.id,
    line: 3,
  });
});

test("snapshotLibraries keeps the texts of what resolved, by absolute path", async () => {
  const ok = serializeProject(lib("class Ok {}"));
  const snap = await snapshotLibraries(
    program('import "../L/ok.wrench" for Ok\nimport "/L/junk.wrench" for J'),
    "/P/p.wrench",
    reader({ "/L/ok.wrench": ok, "/L/junk.wrench": "forms: [" }),
  );
  expect(snap.texts).toEqual({ "/L/ok.wrench": ok });
  expect(snap.problems).toHaveLength(1);
});
