// The Wren modules a packaged Wrench program reaches: its prepared
// program's imports, closed over every module whose classes can arrive in
// it (docs/superpowers/specs/2026-12-04-standalone-wren-apps-design.md).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { DESIGNER_CONTROLS } from "../../../../sdk/wren/generated/designer/index.ts";
import { GENERATED_MODULES } from "../../../../sdk/wren/generated/index.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import type { ProjectDoc } from "../../../../sdk/wren/runtime/project-model.ts";
import { STDLIB_MODULE_FILES } from "../../../../sdk/wren/stdlib-files.ts";
import { closeWrenModules, programWrenImports, WrenLibraryRefusal } from "./wren-modules.ts";

const read = (url: string): ProjectDoc => parseProject(readFileSync(fileURLToPath(url), "utf8"));
const repoFile = (path: string): ProjectDoc =>
  read(new URL(`../../../../${path}`, import.meta.url).href);

/** The module a generated class is in, found through the descriptors. */
const ownerOf = (name: string): string => {
  const owner = GENERATED_MODULES.find((m) =>
    m.descriptors.some((d) => d.kind !== "topic" && d.name === name),
  );
  if (!owner) throw new Error(`no generated class ${name}`);
  return owner.path;
};

const carried = new Set([
  ...GENERATED_MODULES.map((m) => m.path),
  ...Object.keys(STDLIB_MODULE_FILES),
]);

const FORM_APPS = ["calc", "tasks", "telnet", "porthole"];
const formApps = SHIPPED_WRAP_PROJECTS.filter((wap) =>
  FORM_APPS.some((id) => wap.url.includes(`/apps/${id}/`)),
);

describe("Calc's set", () => {
  const calc = repoFile("apps/calc/calc.wap");

  test("holds what Wrench inserts and every placed control's module", async () => {
    const set = closeWrenModules(await programWrenImports(calc));
    for (const module of ["gui/form", "system/program", "std/color", "std/font"])
      expect(set).toContain(module);
    const designs = new Map(DESIGNER_CONTROLS.map((d) => [d.widget, d]));
    const placed = calc.forms.flatMap((f) => f.doc.controls.map((c) => c.type));
    const modules = placed.flatMap((type) => {
      const design = designs.get(type);
      return design ? [design.module] : [];
    });
    expect(placed.length).toBeGreaterThan(0);
    expect(modules.length).toBeGreaterThan(0);
    for (const module of modules) expect(set).toContain(module);
  });

  test("holds no app's module", async () => {
    const set = closeWrenModules(await programWrenImports(calc));
    const appModules = GENERATED_MODULES.filter((m) => m.file.startsWith("apps/")).map(
      (m) => m.path,
    );
    expect(appModules.length).toBeGreaterThan(0);
    for (const module of set) {
      expect(module.startsWith("apps/")).toBe(false);
      expect(appModules).not.toContain(module);
    }
  });

  test("leaves out the project's own units", async () => {
    const imports = await programWrenImports(calc);
    const units = [...calc.modules.map((m) => m.name), ...calc.forms.map((f) => f.doc.form.name)];
    for (const unit of units) expect(imports).not.toContain(unit);
    expect(imports).not.toContain("main");
  });
});

describe("closure follows the classes that arrive", () => {
  test("system/files brings in the module of FileEntry and what it carries", () => {
    const set = closeWrenModules(["system/files"]);
    expect(set).toContain(ownerOf("FileEntry"));
    expect(set).toContain(ownerOf("FileIcon"));
  });

  test("a returned value and a record field bring in their modules, transitively", () => {
    const set = closeWrenModules(["system/dialog"]);
    // Dialog.pickColor and pickFont return a Color and a Font.
    expect(set).toContain(ownerOf("Color"));
    expect(set).toContain(ownerOf("Font"));
    // Dialog.custom takes a WidgetNode as a record field.
    expect(set).toContain(ownerOf("WidgetNode"));
    // WidgetNode's module reaches Widget, whose module reaches Window.
    expect(set).toContain(ownerOf("Widget"));
    expect(set).toContain(ownerOf("Window"));
  });

  test("an event sample's class names its source by name and still arrives", () => {
    // gui/form's events pass Widget and Window samples to blocks.
    const set = closeWrenModules(["gui/form"]);
    expect(set).toContain(ownerOf("Widget"));
    expect(set).toContain(ownerOf("Window"));
  });

  test("each carried module's own imports are carried", async () => {
    // A module's Wren header imports its classes' cross-module superclasses
    // and the library classes its VM members name (emitWrenModule).
    for (const wap of formApps) {
      const set = new Set(closeWrenModules(await programWrenImports(read(wap.url))));
      for (const m of GENERATED_MODULES.filter((g) => set.has(g.path)))
        for (const d of m.descriptors) {
          if (d.kind !== "class" && d.kind !== "value") continue;
          if (d.extends && d.extends.module !== m.path) expect(set).toContain(d.extends.module);
          if (d.kind === "class")
            for (const dep of Object.keys(d.wrenImports ?? {})) expect(set).toContain(dep);
        }
    }
  });

  test("a hand-written library module brings in what it imports", () => {
    const set = closeWrenModules(["lib/store"]);
    for (const module of ["lib/store", "std/json", "std/signal", "system/files", "std/timers"])
      expect(set).toContain(module);
    // Wren's optional modules are the VM's own; a package carries none.
    expect(set).not.toContain("random");
  });

  test("an import nothing provides is refused", () => {
    expect(() => closeWrenModules(["no/such-module"])).toThrow(/no\/such-module/);
  });

  test("the set is sorted and has no duplicates", () => {
    const set = closeWrenModules(["system/dialog", "gui/form", "system/dialog"]);
    expect(set).toEqual([...new Set(set)].sort());
  });
});

describe("shipped .wap programs", () => {
  test("the four form apps are found", () => {
    expect(formApps.length).toBe(FORM_APPS.length);
  });

  for (const wap of formApps)
    test(`${wap.path} returns a set of carried modules`, async () => {
      const set = closeWrenModules(await programWrenImports(read(wap.url)));
      expect(set.length).toBeGreaterThan(0);
      for (const module of set) expect(carried.has(module)).toBe(true);
    });

  test("every shipped .wap gets a set or is refused for its library", async () => {
    for (const wap of SHIPPED_WRAP_PROJECTS) {
      const project = read(wap.url);
      try {
        const set = closeWrenModules(await programWrenImports(project));
        for (const module of set) expect(carried.has(module)).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(WrenLibraryRefusal);
      }
    }
  });
});

test("a program importing a Wrench library is refused, naming it", async () => {
  const hearts = repoFile("apps/wrench/samples/hearts.wrench");
  const refused = await programWrenImports(hearts).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(WrenLibraryRefusal);
  expect(refused instanceof Error ? refused.message : null).toBe(
    "Hearts imports the Wrench library Card Table, which standalone apps do not carry yet",
  );
});
