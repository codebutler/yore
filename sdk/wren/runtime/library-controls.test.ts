import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A library's UserControls (F15.5): what `Library.controls` exports, the
// generated base module their `is UserControl` reads as, and a program that
// places one from a library it imports — run on the real VM.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  libraryBaseModule,
  libraryUnitId,
  resolveLibraries,
  type LibraryReader,
} from "./libraries.ts";
import { parseProject, serializeProject, type ProjectDoc } from "./project-model.ts";
import { libraryControlsOf, projectControls } from "./controls/project-controls.ts";
import { startTestRun } from "./test-run.ts";

const STAR_RATING = parseProject(
  readFileSync(
    new URL("../../../test-fixtures/wrench/star-rating.wrench", import.meta.url),
    "utf8",
  ),
);
const LIB = "/Home/Library/Wrench/Controls/Stars.wrench";
const FILE = "/Home/Documents/Dinner.wrench";

/** Star Rating's Rating, as a library of its own (no forms). */
const library: ProjectDoc = {
  ...STAR_RATING,
  project: { ...STAR_RATING.project, name: "Stars", startup: "main" },
  forms: [],
};
/** Star Rating's form, placing the library's Rating instead of its own. */
const program: ProjectDoc = {
  ...STAR_RATING,
  userControls: [],
  forms: STAR_RATING.forms.map((f) => ({
    ...f,
    doc: {
      ...f.doc,
      code: `import "${LIB}" for Rating\n${f.doc.code}`,
    },
  })),
};
const read: LibraryReader = (path) =>
  fixturePromise(() => (path === LIB ? serializeProject(library) : null));

describe("library UserControls", () => {
  test("a library exports its UserControls under lib: ids, and their classes", async () => {
    const resolved = await resolveLibraries(program, FILE, read);
    expect(resolved.problems).toEqual([]);
    const lib = requireFixture(
      resolved.libraries.get(LIB),
      "library-controls.test.ts:49: expected resolved.libraries.get(LIB)",
    );
    expect(lib.classes).toContain("Rating");
    expect(lib.controls.map((u) => u.id)).toEqual([libraryUnitId(LIB, "u_rating")]);
    // Its base classes are a module of their own, which its source imports
    // first; every written line keeps its place after that one line.
    expect(resolved.modules[libraryBaseModule(LIB)]).toContain("class Rating__UserControl_");
    expect(lib.source.split("\n")[0]).toBe(
      `import "${libraryBaseModule(LIB)}" for WrenchParts_, Rating__UserControl_`,
    );
    expect(lib.source).toContain("class Rating is Rating__UserControl_ {");
    const unit = requireFixture(
      lib.units.find((u) => u.id === "u_rating"),
      'library-controls.test.ts:59: expected lib.units.find((u) => u.id === "u_rating")',
    );
    expect(lib.source.split("\n")[unit.startLine - 1]).toBe(
      library.userControls[0].doc.code.split("\n")[0],
    );
  });

  test("the program's registry offers the library's Rating", async () => {
    const resolved = await resolveLibraries(program, FILE, read);
    const types = projectControls(program, libraryControlsOf(resolved));
    expect(types.has("Rating")).toBe(true);
    expect(types.type("Rating").events.map((e) => e.name)).toContain("Changed");
    // One registry per resolution.
    expect(projectControls(program, libraryControlsOf(resolved))).toBe(types);
  });

  test("a UserControl whose class is not on UserControl is a problem at the import", async () => {
    const broken: ProjectDoc = {
      ...library,
      userControls: library.userControls.map((u) => ({
        ...u,
        doc: { ...u.doc, code: u.doc.code.replace("is UserControl", "") },
      })),
    };
    const resolved = await resolveLibraries(program, FILE, (p) =>
      fixturePromise(() => (p === LIB ? serializeProject(broken) : null)),
    );
    expect(resolved.problems.map((p) => p.message)).toEqual([
      "Stars's Rating must be declared `class Rating is UserControl`.",
    ]);
  });

  test("a library UserControl another one already names is a problem at the import", async () => {
    const own = { ...program, userControls: STAR_RATING.userControls };
    const resolved = await resolveLibraries(own, FILE, read);
    expect(resolved.problems.map((p) => [p.line, p.message])).toEqual([
      [1, "Stars's Rating has the name of this project's own UserControl."],
    ]);
  });

  test("placed from a library, each Rating is its own object and the form hears it", async () => {
    const sample = await startTestRun(program, {
      file: FILE,
      libraries: new Map([[LIB, serializeProject(library)]]),
    });
    expect(sample.vm.errors()).toEqual([]);
    const food = `${program.forms[0].id}/c_rating1`;
    const service = `${program.forms[0].id}/c_rating2`;
    expect(sample.controlOf(food, "score")).toBe("0 / 5");
    expect(sample.controlOf(service, "score")).toBe("2 / 5");
    expect(sample.controlOf(service, "score", "foreground")).toBe("accent");
    expect(await sample.fire("c_rating1/c_star3", "Click")).toBe(0);
    expect(sample.controlOf(food, "score")).toBe("3 / 5");
    expect(sample.get("heard", "text")).toBe("Food: 3 of 5");
    expect(await sample.fire("c_rating2/c_star5", "Click")).toBe(0);
    expect(sample.get("heard", "text")).toBe("Service: 5 of 5");
    await sample.vm.dispose();
  });
});
