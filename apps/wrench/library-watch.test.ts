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
    read: async (p) => {
      reads.push(p);
      return files.get(p) ?? null;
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
    "Contacts has no Card: it declares Contacts in its modules.",
  ]);

  // Another window saves the library: it is read again.
  files.set(LIB, lib("class Contacts {}\nclass Card {}"));
  watchers.get(LIB)!();
  await tick();
  expect(watch.resolved.get()?.problems).toEqual([]);

  watch.dispose();
  expect(watchers.size).toBe(0);
});
