// The Wren modules a packaged Wrench program reaches
// (docs/superpowers/specs/2026-12-04-standalone-wren-apps-design.md, Goal 2).
//
// `programWren` reads the imports of the program as it RUNS: the
// prepared program (prepareProgram), so the prelude's and the control
// builders' imports count as much as the user's, and so do its Wrench
// libraries' (whose texts the package carries). `closeWrenModules` closes
// that list over every module a class can arrive from. A handle or value of
// a class the program never imported loads its module on arrival
// (`ClassModules_.load_`, sdk/wren/bindings/emit-wren.ts), so a package must
// carry the module of every class a reached module's members return, take as
// a record field, or pass to a block. Everything comes from the generated
// descriptors and the hand-written modules' own text: no module list, and
// nothing here knows a program, module or class by name.

import { readFileSync } from "node:fs";
import {
  ctorList,
  type AnyDesc,
  type Ctors,
  type MethodDesc,
} from "../../../../sdk/wren/bindings/define.ts";
import type { Params, WrenType } from "../../../../sdk/wren/bindings/types.ts";
import { GENERATED_MODULES } from "../../../../sdk/wren/generated/index.ts";
import { fullGeneratedBindings } from "../../../../sdk/wren/full-generated-bindings.ts";
import {
  bindGeneratedBindingsSource,
  hasGeneratedBindingsSource,
} from "../../../../sdk/wren/generated-bindings-source.ts";
import { parseImports } from "../../../../sdk/wren/language/imports.ts";
import {
  isLibraryImport,
  resolveLibraryPath,
  rootedName,
  withImportRoots,
} from "../../../../sdk/wren/module-names.ts";
import { tokenize } from "../../../../sdk/wren/outline.ts";
import { IMPORTABLE_MODULES, OPTIONAL_CLASSES } from "../../../../sdk/wren/reference.ts";
import { prepareProgram } from "../../../../sdk/wren/runtime/program-source.ts";
import type { ProjectDoc } from "../../../../sdk/wren/runtime/project-model.ts";
import { STDLIB_MODULE_FILES } from "../../../../sdk/wren/stdlib-files.ts";

/** A program whose Wrench library a package cannot carry. */
export class WrenLibraryRefusal extends Error {
  readonly library: string;
  constructor(project: string, library: string, why: string) {
    super(`${project} imports the Wrench library ${library}, which ${why}`);
    this.name = "WrenLibraryRefusal";
    this.library = library;
  }
}

/** The program's own module and the bootstrap: compiled in, never loaded. */
const MAIN_MODULE = "main";

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A library's name as its file names it (`@libraries/Card Table.wrench`). */
const libraryName = (path: string) =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.wrench$/i, "");

/** Every module path an `import` in `source` names. */
function importsOf(source: string): string[] {
  return parseImports(tokenize(source)).map((i) => i.module);
}

/** Where the build resolves a program's rooted library imports
 *  (`@libraries/…`): a folder of its own per root, away from any desktop.
 *  What it reads there is carried under the rooted name, which the packaged
 *  app resolves under its own roots. */
const buildRoots = (names: Iterable<string>) =>
  Object.fromEntries([...names].map((name) => [name, `/@${name}`]));

/** The roots the names in `libraries` are under (`@libraries/…` → "libraries"). */
function rootsNamed(libraries: Readonly<Record<string, string>>): string[] {
  const roots = new Set<string>(["libraries"]);
  for (const name of Object.keys(libraries)) {
    const root = /^@([A-Za-z][\w-]*)\//.exec(name)?.[1];
    if (root) roots.add(root);
  }
  return [...roots];
}

/** What a package carries of a program's Wren. */
export interface ProgramWren {
  /** Every Wren module the prepared program and its libraries import,
   *  sorted (closeWrenModules closes it). */
  readonly imports: readonly string[];
  /** The text of each Wrench library the program reaches, by the name the
   *  packaged app resolves (`@libraries/Card Table.wrench`, or an absolute
   *  path under no root). */
  readonly libraries: Readonly<Record<string, string>>;
}

/**
 * What the prepared program reaches: every Wren module its units, the
 * forms' generated base classes, the prelude, the boot, the answers, the
 * documents and the startup import, and its Wrench libraries' too; and those
 * libraries' texts. `libraries` holds the library files the build can
 * read, by the name the program's imports give them (`@libraries/Card
 * Table.wrench`). The project's own units are not modules it loads. A
 * library the build cannot find, or one imported where libraries are not
 * resolved, is refused (`WrenLibraryRefusal`); a program that does not
 * prepare throws its problem.
 */
export async function programWren(
  project: ProjectDoc,
  libraries: Readonly<Record<string, string>> = {},
): Promise<ProgramWren> {
  const name = project.project.name || "The program";
  // The program is prepared against the whole desktop library (its forms'
  // controls are named by the library's classes): a build realm with no
  // bindings source of its own offers the complete one meanwhile.
  const release = hasGeneratedBindingsSource()
    ? null
    : bindGeneratedBindingsSource(fullGeneratedBindings);
  return withImportRoots(buildRoots(rootsNamed(libraries)), async () => {
    const missing: string[] = [];
    const prepared = await prepareProgram(project, {
      readLibrary: (path) => {
        const text = libraries[rootedName(path)];
        if (text === undefined) missing.push(rootedName(path));
        return Promise.resolve(text ?? null);
      },
    }).finally(() => release?.());
    if (!prepared.ok) {
      const problem = prepared.problem;
      const absent = missing[0];
      if (problem.kind === "library" && absent !== undefined)
        throw new WrenLibraryRefusal(
          name,
          libraryName(absent),
          `the build cannot find (${absent}): it carries only the libraries the app ships with`,
        );
      throw new Error(
        problem.kind === "project"
          ? `${name} does not prepare: ${problem.message}`
          : `${name} does not prepare: ${problem.problems.map((p) => p.message).join("; ")}`,
      );
    }
    const program = prepared.program;
    const resolved = program.resolved;
    const own = new Set(
      [...project.forms, ...project.userControls].flatMap((f) => [f.id, f.doc.form.name]),
    );
    for (const m of project.modules) own.add(m.id).add(m.name);
    // Each text, with the file its library imports are relative to: the
    // program's (no file, as the packaged run has none) or a library's.
    const texts: [from: string, text: string][] = [
      program.source.source,
      program.prelude,
      program.boot,
      program.answers,
      program.documents,
      program.startup.source,
      program.startup.followup,
    ].map((text) => ["", text]);
    for (const [module, text] of Object.entries(resolved.modules))
      texts.push([module.replace(/#usercontrols$/, ""), text]);
    const out = new Set<string>();
    for (const [from, text] of texts)
      for (const module of importsOf(text)) {
        if (isLibraryImport(module)) {
          // Library resolution reads only the forms' and modules' imports
          // (a library's: its modules' and UserControls'), so a program
          // UserControl's library import reaches here unresolved.
          if (!resolved.libraries.has(resolveLibraryPath(from, module)))
            throw new WrenLibraryRefusal(
              name,
              libraryName(module),
              "the build cannot carry: a UserControl's code imports it, where libraries are not resolved",
            );
          continue;
        }
        if (!own.has(module) && module !== MAIN_MODULE && !(module in resolved.modules))
          out.add(module);
      }
    const carried: Record<string, string> = {};
    for (const path of [...resolved.libraries.keys()].sort(byCodeUnit))
      carried[rootedName(path)] = libraries[rootedName(path)] ?? "";
    return { imports: [...out].sort(byCodeUnit), libraries: carried };
  });
}

/** The module each generated class is in, as the bootstrap's `ClassModules_`
 *  derives it (sdk/wren/stdlib.ts): a class name is unique across modules. */
const CLASS_MODULES: ReadonlyMap<string, string> = new Map(
  GENERATED_MODULES.flatMap((m) =>
    m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [[d.name, m.path] as const])),
  ),
);

const GENERATED: ReadonlyMap<string, readonly AnyDesc[]> = new Map(
  GENERATED_MODULES.map((m) => [m.path, m.descriptors]),
);

/** Wren's optional modules (`random`, `meta`): the VM links them itself. */
const VM_MODULES: ReadonlySet<string> = new Set(
  Object.entries(IMPORTABLE_MODULES)
    .filter(([, classes]) =>
      classes.every((c) => (OPTIONAL_CLASSES as readonly string[]).includes(c)),
    )
    .map(([module]) => module),
);

const REPOSITORY = new URL("../../../../", import.meta.url);

/** The modules a hand-written library module imports. */
function handWrittenImports(file: string): string[] {
  return importsOf(readFileSync(new URL(file, REPOSITORY), "utf8"));
}

/** The class names a value of `type` can bring in when it arrives: every
 *  class in it, its record fields and its block parameters included. A
 *  value class's own fields are its module's, read with that module. */
function arriving(type: WrenType | undefined, out: Set<string>): void {
  if (!type) return;
  if (type.cls) out.add(type.cls.name);
  arriving(type.of, out);
  if (type.type !== "value") for (const f of Object.values(type.fields ?? {})) arriving(f, out);
  for (const p of Object.values(type.params ?? {})) arriving(p, out);
  for (const a of type.anyOf ?? []) arriving(a, out);
}

/** The class names a parameter of `type` can bring in: those it takes as a
 *  record field and those it passes to a block. A handle or value the
 *  program passes itself is one it already has. */
function taken(type: WrenType, out: Set<string>): void {
  if (type.type === "record") {
    for (const f of Object.values(type.fields ?? {})) arriving(f, out);
    if (type.of) taken(type.of, out);
  } else if (type.type === "fn") {
    for (const p of Object.values(type.params ?? {})) arriving(p, out);
  } else if (type.type === "list" && type.of) {
    taken(type.of, out);
  } else if (type.type === "oneOf") {
    for (const a of type.anyOf ?? []) taken(a, out);
  }
}

function method(m: MethodDesc, out: Set<string>): void {
  for (const p of Object.values(m.params)) taken(p, out);
  arriving(m.returns, out);
}

function parameters(params: Params, out: Set<string>): void {
  for (const p of Object.values(params)) taken(p, out);
}

function constructors(ctors: Ctors, out: Set<string>): void {
  for (const entry of Object.values(ctors))
    for (const c of ctorList(entry)) parameters(c.params, out);
}

/** The modules one generated module's descriptors reach: the owners of the
 *  classes that can arrive, its classes' superclasses' and the library
 *  modules its VM members name (both imported by its Wren header). */
function generatedReach(descriptors: readonly AnyDesc[]): string[] {
  const classes = new Set<string>();
  const modules: string[] = [];
  for (const d of descriptors) {
    if (d.kind === "topic") {
      for (const p of Object.values(d.payload)) arriving(p, classes);
      continue;
    }
    for (const p of Object.values(d.props)) arriving(p.type, classes);
    for (const m of Object.values(d.methods)) method(m, classes);
    if (d.kind === "class" || d.kind === "value") {
      if (d.extends) classes.add(d.extends.name);
      constructors(d.constructors, classes);
    }
    if (d.kind === "class") {
      for (const e of Object.values(d.events))
        for (const a of Object.values(e.args)) arriving(a, classes);
      modules.push(...Object.keys(d.wrenImports ?? {}));
    }
    if (d.kind === "value") {
      for (const f of Object.values(d.fields)) arriving(f, classes);
      for (const s of Object.values(d.statics)) method(s, classes);
      for (const p of Object.values(d.staticProps)) arriving(p.type, classes);
    }
  }
  for (const name of classes) {
    const owner = CLASS_MODULES.get(name);
    if (owner) modules.push(owner);
  }
  return modules;
}

/**
 * The modules a package carries for a program importing `imports`, sorted:
 * the generated modules and hand-written library modules it imports, and
 * every one a reached module's classes can bring in, recursively. A
 * hand-written module's own imports are followed. Wren's optional modules
 * are the VM's and are left out; an import nothing provides is refused.
 */
export function closeWrenModules(imports: readonly string[]): string[] {
  const reached = new Set<string>();
  const queue = [...imports];
  for (let module = queue.shift(); module !== undefined; module = queue.shift()) {
    if (reached.has(module) || module === MAIN_MODULE || VM_MODULES.has(module)) continue;
    const descriptors = GENERATED.get(module);
    const file = STDLIB_MODULE_FILES[module];
    if (descriptors) queue.push(...generatedReach(descriptors));
    else if (file !== undefined) queue.push(...handWrittenImports(file));
    else throw new Error(`No Wren module "${module}" is generated or written for a package`);
    reached.add(module);
  }
  return [...reached].sort(byCodeUnit);
}

/** A packaged bindings source's module fields for a carried set: the set
 *  itself, the descriptors of its generated modules, and every generated
 *  module's name (what an emitted `wren-bindings.ts` spells out). */
export function carriedSourceModules(modules: readonly string[]) {
  return {
    modules,
    generated: GENERATED_MODULES.filter((module) => modules.includes(module.path)),
    libraryModules: GENERATED_MODULES.map((module) => module.path),
  };
}
