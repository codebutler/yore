import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { signal } from "../../sdk/std/signal.ts";
import {
  addModule,
  blankProject,
  serializeProject,
  setModuleCode,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { setCode } from "../../sdk/wren/runtime/form-model.ts";
import { libraryImportKey, watchLibraries } from "./library-watch.ts";

const LIB = "/Home/Lib/Contacts.wrench";
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function lib(code: string): string {
  const p: ProjectDoc = { ...blankProject(), forms: [] };
  const added = addModule(p);
  return serializeProject(setModuleCode(added.project, added.id, code));
}
function program(code: string): ProjectDoc {
  const p = blankProject("f_main");
  return { ...p, forms: p.forms.map((f) => ({ ...f, doc: setCode(f.doc, code) })) };
}

test("the key follows the imports only: files as resolved, and their names", () => {
  const a = program('import "../Lib/Contacts.wrench" for Contacts\nvar x = 1');
  const b = program('import "../Lib/Contacts.wrench" for Contacts\nvar x = 2');
  expect(libraryImportKey(a, "/Home/Apps/app.wrench")).toBe(`${LIB} Contacts`);
  expect(libraryImportKey(b, "/Home/Apps/app.wrench")).toBe(
    libraryImportKey(a, "/Home/Apps/app.wrench"),
  );
});

test("resolves, reads again when the imports or a library file change, and stops", async () => {
  const files = new Map([[LIB, lib("class Contacts {}")]]);
  const reads: string[] = [];
  const watchers = new Map<string, () => void>();
  const project = signal(program(`import "${LIB}" for Contacts`));
  const watch = watchLibraries({
    project,
    path: signal("/Home/Apps/app.wrench"),
    read: (p) => {
      return fixturePromise(() => {
        reads.push(p);
        return files.get(p) ?? null;
      });
    },
    watch: (p, changed) => {
      watchers.set(p, changed);
      return () => watchers.delete(p);
    },
    delayMs: 1,
  });
  await tick();
  expect(watch.resolved.get()?.libraries.get(LIB)?.classes).toEqual(["Contacts"]);
  expect([...watchers.keys()]).toEqual([LIB]);

  // Typing that leaves the imports alone reads nothing.
  project.set(program(`import "${LIB}" for Contacts\nvar y = 1`));
  await tick();
  expect(reads).toHaveLength(1);

  // A name the library does not declare is a problem at the import.
  project.set(program(`import "${LIB}" for Contacts, Card`));
  await tick();
  expect(watch.resolved.get()?.problems.map((p) => p.message)).toEqual([
    "Contacts has no Card: it exports Contacts.",
  ]);

  // Another window saves the library: it is read again.
  files.set(LIB, lib("class Contacts {}\nclass Card {}"));
  requiredFixtureValue(
    watchers.get(LIB),
    "resolves, reads again when the imports or a library file change, and stops requires watchers.get(LIB)",
  )();
  await tick();
  expect(watch.resolved.get()?.problems).toEqual([]);

  watch.dispose();
  expect(watchers.size).toBe(0);
});

// ── Controls packs (F15.5) ──────────────────────────────────────────────
const STARS = "/Home/Library/Wrench/Controls/Stars.wrench";
async function starsPack(): Promise<string> {
  const { parseProject } = await import("../../sdk/wren/runtime/project-model.ts");
  const stars = parseProject(
    await Bun.file(
      new URL("../../test-fixtures/wrench/star-rating.wrench", import.meta.url),
    ).text(),
  );
  return serializeProject({
    ...stars,
    project: { ...stars.project, name: "Stars", startup: "main" },
    forms: [],
  });
}

test("the Controls folder's packs: projects with UserControls, read again on a change", async () => {
  const { watchControlPacks } = await import("./library-watch.ts");
  const files = new Map([
    [STARS, await starsPack()],
    ["/Home/Library/Wrench/Controls/Modules.wrench", lib("class Plain {}")],
    ["/Home/Library/Wrench/Controls/Junk.wrench", "not: [a project"],
  ]);
  let changed = () => {};
  const packs = watchControlPacks({
    list: () => fixturePromise(() => [...files.keys()]),
    read: (p) => fixturePromise(() => files.get(p) ?? null),
    watch: (fn) => {
      changed = fn;
      return () => {};
    },
    delayMs: 1,
  });
  await tick();
  // A pack with no UserControls, and a file that is no project, are left out.
  expect(packs.packs.get().map((p) => [p.title, p.controls.map((u) => u.doc.form.name)])).toEqual([
    ["Stars", ["Rating"]],
  ]);
  files.delete(STARS);
  changed();
  await tick(20);
  expect(packs.packs.get()).toEqual([]);
  packs.dispose();
});

test("placing a pack's UserControl needs its import once, on the form that places it", async () => {
  const { packImport } = await import("./library-watch.ts");
  const { parseLibrary } = await import("../../sdk/wren/runtime/libraries.ts");
  const pack = parseLibrary(STARS, await starsPack());
  if ("error" in pack) throw new Error(pack.error);
  const path = "/Home/Documents/Dinner.wrench";
  const bare = program("class Form1 is Window {}");
  const form = bare.forms[0].id;
  expect(packImport(bare, path, form, "Rating", [pack])).toEqual({ path: STARS, name: "Rating" });
  // A Toolbox control, or one nothing provides: none.
  expect(packImport(bare, path, form, "Button", [pack])).toBeNull();
  // Imported for it already, or imported for something else on this form
  // (the name is added to that line).
  expect(
    packImport(program(`import "${STARS}" for Rating`), path, form, "Rating", [pack]),
  ).toBeNull();
  expect(
    packImport(
      program(`import "../Library/Wrench/Controls/Stars.wrench" for Other`),
      path,
      form,
      "Rating",
      [pack],
    ),
  ).toEqual({ path: STARS, name: "Rating" });
  // Another unit imports the library: the class is in scope already.
  const added = addModule(bare);
  const withModule = setModuleCode(added.project, added.id, `import "${STARS}"`);
  expect(packImport(withModule, path, form, "Rating", [pack])).toBeNull();
});
