// Library imports resolve `@libraries/` through the desktop roots; register
// them here too, so resolving a project's libraries needs no VM first.
import "../import-roots.ts";
import { defined } from "../invariants.ts";
// Libraries (F12) — pure, bun-tested; the VFS is an injected reader.
//
// A library is an ordinary `.wrench` project. A program uses one with Wren's
// own import, naming the file (absolute, or relative to the importing file):
//
//   import "Contacts.wrench" for Contacts, AddressCard
//
// The import lines ARE the references: there is no list of libraries anywhere
// else, so everything that needs one — the run, Make App, the Project
// Explorer, the language service, (F15) the Toolbox — derives it from
// `libraryImports`, over the code as it is now.
//
// What a library exports is its MODULES and its USERCONTROLS (F15.5): their
// code, as one Wren module whose name is the library's absolute path (the
// bridge's resolveModuleFn makes every spelling of the path that one name,
// sdk/wren/module-names.ts). A library's forms are for running it on its own;
// they compile against the importing program's form runtime, which a library
// does not have, so they are not exported.
//
// A UserControl's class says `is UserControl`; in a run that is its generated
// base class (prelude.ts userControlBaseSource). A project's own UserControls
// get theirs from the prelude, in "main". A library's get theirs from a
// generated module of their own, `<path>#usercontrols`, which imports the
// prelude's plumbing from "main" and which the library's module imports on
// its first line; the library's last lines declare each one's run class and
// register its maker, so a form that places one can make it. Every place a
// library UserControl is known by an id — the run's parts, the language
// service's units — it is `lib:<path>#<its id>` (libraryUnitId).
//
// The VM loads modules synchronously, and reading a file is not, so the run
// resolves every library first — its imports, their imports — and hands the
// VM their sources by path (createVM's `modules`).

import { tokenize } from "../outline.ts";
import { findClass, outline } from "./code-model.ts";
import { isLibraryImport, resolveLibraryPath } from "../module-names.ts";
import {
  bootClassSource,
  buildImports,
  bootFormParts,
  buildSourceOf,
  preludeForms,
  runClassName,
  runnableUserControlCode,
  userControlBaseName,
  userControlBaseSource,
  wrenString,
} from "./prelude.ts";
import {
  locateLine,
  parseProject,
  serializeProject,
  type ProjectDoc,
  type ProjectSource,
  type SourceUnit,
} from "./project-model.ts";
import { TRAY_KINDS_ALL, trayImports } from "./tray-model.ts";

/** One `import "<file>.wrench" for …` line. */
export interface LibraryImport {
  /** The path as written. */
  readonly name: string;
  /** The names it imports (`for Contacts, AddressCard`), as the library
   *  spells them (an `as` rename is the importer's business). */
  readonly names: readonly string[];
  /** 1-based line of the `import`. */
  readonly line: number;
  /** Offsets of the path string, quotes included (a diagnostic's span). */
  readonly start: number;
  readonly end: number;
}

function importPathLiteral(text: string): string {
  return text
    .slice(1, -1)
    .replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, escaped: string) => {
      if (escaped === "n") return "\n";
      if (escaped === "r") return "\r";
      if (escaped === "t") return "\t";
      if (escaped === "0") return "\0";
      if (/^[xuU]/.test(escaped) && escaped.length > 1)
        return String.fromCodePoint(Number.parseInt(escaped.slice(1), 16));
      return escaped;
    });
}

/** Every library import in one file's code, in order. */
export function libraryImports(code: string): LibraryImport[] {
  const tokens = tokenize(code);
  const out: LibraryImport[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = defined(tokens[i], "required tokens[i]");
    const path = defined(tokens[i + 1], "required tokens[i + 1]");
    if (t.text !== "import" || path.kind !== "string") continue;
    const name = importPathLiteral(path.text);
    if (!isLibraryImport(name)) continue;
    const names: string[] = [];
    let j = i + 2;
    if (tokens[j]?.text === "for") {
      j++;
      while (j < tokens.length && defined(tokens[j], "required tokens[j]").line === t.line) {
        const tok = defined(tokens[j], "required tokens[j]");
        if (tok.kind === "ident") names.push(tok.text);
        // `Contacts as People`: skip the rename.
        if (tokens[j + 1]?.text === "as") j += 2;
        j++;
        if (tokens[j]?.text !== ",") break;
        j++;
      }
    }
    out.push({ name, names, line: t.line, start: path.start, end: path.end });
  }
  return out;
}

/** A library unit's id wherever the importing program knows it: its
 *  modules' as units of the language service, its UserControls' as those and
 *  as the run's (`lib:<path>#<id>`). */
export function libraryUnitId(path: string, unitId: string): string {
  return `lib:${path}#${unitId}`;
}

/** The library and unit a `libraryUnitId` names, or null for the project's
 *  own. */
export function parseLibraryUnit(unit: string): { path: string; moduleId: string } | null {
  if (!unit.startsWith("lib:")) return null;
  const hash = unit.lastIndexOf("#");
  return hash < 0 ? null : { path: unit.slice(4, hash), moduleId: unit.slice(hash + 1) };
}

/** The generated module a library's UserControls' base classes are in. */
export function libraryBaseModule(path: string): string {
  return `${path}#usercontrols`;
}

/** The units of a library's source that are generated, not written: the
 *  import of its UserControls' base classes, and their run classes. */
export const LIBRARY_HEADER_UNIT = "#header";
export const LIBRARY_TRAILER_UNIT = "#trailer";

/** A library's UserControls, as the importing program's: the same documents
 *  under their `lib:` ids. */
export function libraryControls(
  project: ProjectDoc,
  path: string,
): { readonly id: string; readonly doc: ProjectDoc["userControls"][number]["doc"] }[] {
  return project.userControls.map((u) => ({ id: libraryUnitId(path, u.id), doc: u.doc }));
}

/** A library's code as the VM compiles it: every module, then every
 *  UserControl's class on its base class, one text (its forms are not
 *  exported). With UserControls it opens with the import of their base
 *  classes and ends with their run classes; those are units of their own, so
 *  every written line keeps its place. */
export function librarySource(project: ProjectDoc, path: string): ProjectSource {
  const parts: string[] = [];
  const units: SourceUnit[] = [];
  let line = 1;
  const add = (id: string, kind: SourceUnit["kind"], name: string, code: string) => {
    const text = code.endsWith("\n") ? code : code + "\n";
    const lineCount = text.split("\n").length - 1;
    units.push({ id, kind, name, startLine: line, lineCount });
    parts.push(text);
    line += lineCount;
  };
  const controls = project.userControls;
  if (controls.length)
    add(
      LIBRARY_HEADER_UNIT,
      "module",
      "UserControl",
      `import ${wrenString(libraryBaseModule(path))} for WrenchParts_, ${controls
        .map((u) => userControlBaseName(u.doc.form.name))
        .join(", ")}`,
    );
  for (const m of project.modules) add(m.id, "module", m.name, m.code);
  for (const u of controls)
    add(
      u.id,
      "usercontrol",
      u.doc.form.name,
      runnableUserControlCode(u.doc.code, u.doc.form.name) ?? u.doc.code,
    );
  if (controls.length)
    add(
      LIBRARY_TRAILER_UNIT,
      "module",
      "UserControl",
      controls
        .flatMap((u) => [
          bootClassSource({ name: u.doc.form.name, userConstructor: userConstructor(u.doc) }),
          `WrenchParts_.maker_(${wrenString(libraryUnitId(path, u.id))}, Fn.new { ${runClassName(u.doc.form.name)}.new() })`,
        ])
        .join("\n"),
    );
  return { source: parts.join(""), units, prefixLines: 0 };
}

/** Whether a class's code declares `construct new()` (its run class calls
 *  it). */
function userConstructor(doc: { readonly code: string; readonly form: { readonly name: string } }) {
  return !!findClass(outline(doc.code), doc.form.name)?.members.some(
    (m) => m.kind === "constructor" && m.name === "new" && m.params.length === 0,
  );
}

/** The library a UserControl named `name` comes from: the first, in the
 *  order they were reached, that exports one (the registry's choice). */
export function libraryOfControl(resolved: ResolvedLibraries, name: string): Library | null {
  for (const lib of resolved.libraries.values())
    if (lib.controls.some((u) => u.doc.form.name === name)) return lib;
  return null;
}

/** The generated module of a library's UserControls' base classes (F15.5):
 *  what their `is UserControl` reads as, over the prelude's plumbing in
 *  "main". Null for a library with none. */
export function libraryBaseSource(project: ProjectDoc, path: string): string | null {
  if (!project.userControls.length) return null;
  const units = preludeForms(libraryControls(project, path));
  return [
    'import "main" for WrenchWindows_, WrenchParts_, WrenchHost_, WrenchPlace_, WrenchBind_, WrenchTray_, WrenchRowsDebug_, Refs_',
    // A tray kind is its declared module's class (a Store is lib/store's, a
    // Timer std/timers', F16 § 4.4).
    ...trayImports(
      units.flatMap((u) => u.tray ?? []),
      TRAY_KINDS_ALL,
      // wren-name-ok: what the std/signal import below already brings in
      ["Signal"],
    ),
    // A UserControl's `live { … }` is a Computed (prelude.ts, F16 § 2.1).
    'import "std/signal" for Signal',
    // Their controls classes (control-source.ts), over the widget classes.
    ...buildImports(units),
    ...units.map((u) => buildSourceOf(u, "part")),
    ...units.map((u) =>
      userControlBaseSource({
        id: u.id,
        name: u.name,
        handlers: u.handlers ?? [],
        // Its getters, tray, bound rows and Repeaters, as a form's base gets.
        ...bootFormParts(u),
        surface: u.surface ?? { forwarded: [], codeProps: [], raises: [] },
      }),
    ),
  ].join("\n");
}

/** The class names a library exports: every class its modules declare, and
 *  its UserControls. */
export function libraryClasses(project: ProjectDoc): string[] {
  return [
    ...project.modules.flatMap((m) => outline(m.code).classes.map((c) => c.name)),
    ...project.userControls.map((u) => u.doc.form.name),
  ];
}

/** A resolved library. */
export interface Library {
  /** Its absolute path: its module's name. */
  readonly path: string;
  /** What it calls itself: its project name, else its file name. */
  readonly title: string;
  readonly project: ProjectDoc;
  /** Its module source and where each of its modules starts in it. */
  readonly source: string;
  readonly units: readonly SourceUnit[];
  /** The classes it exports. */
  readonly classes: readonly string[];
  /** Its UserControls (F15.5), under their `lib:` ids: control types for
   *  the program's forms and the Toolbox. */
  readonly controls: readonly {
    readonly id: string;
    readonly doc: ProjectDoc["userControls"][number]["doc"];
  }[];
}

/** Something wrong with an import, at the line that wrote it. */
export interface LibraryProblem {
  /** The file whose import it is: null for the program itself, else a
   *  library's path. */
  readonly from: string | null;
  /** The form or module (id) of that file the import is in. */
  readonly unit: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly message: string;
}

/** Everything a program's libraries resolve to. */
export interface ResolvedLibraries {
  /** Every library reached, by absolute path (imports of imports too). */
  readonly libraries: ReadonlyMap<string, Library>;
  /** The files the program itself imports, in order, found or not. */
  readonly direct: readonly string[];
  /** Their sources as the VM's modules, by path. */
  readonly modules: Readonly<Record<string, string>>;
  readonly problems: readonly LibraryProblem[];
}

/** A library file's text as the library it is, or why it cannot be one. */
export function parseLibrary(path: string, text: string): Library | { error: string } {
  let project: ProjectDoc;
  try {
    project = parseProject(text);
  } catch (error) {
    return { error: `${path} is not a Wrench project it can use: ${(error as Error).message}` };
  }
  const { source, units } = librarySource(project, path);
  return {
    path,
    title: project.project.name || stem(path),
    project,
    source,
    units,
    classes: libraryClasses(project),
    controls: libraryControls(project, path),
  };
}

/** Reads a file's text; null when there is none. */
export type LibraryReader = (path: string) => Promise<string | null>;

const stem = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.wrench$/i, "");

/**
 * Every library `project` (the file at `path`) imports, and theirs, read with
 * `read`. A library imported twice, or in a cycle, is read once. A missing
 * file, a file that is not a Wrench project and a name a library does not
 * declare are problems at the import; the rest still resolve.
 */
export async function resolveLibraries(
  project: ProjectDoc,
  path: string,
  read: LibraryReader,
): Promise<ResolvedLibraries> {
  const libraries = new Map<string, Library>();
  const problems: LibraryProblem[] = [];
  const failed = new Set<string>();
  const direct: string[] = [];
  // Files still to read, with the imports that named them.
  type Wanted = { from: string | null; fromPath: string; unit: string; imp: LibraryImport };
  const queue: Wanted[] = [];
  const want = (from: string | null, fromPath: string, units: readonly UnitCode[]) => {
    for (const u of units)
      for (const imp of libraryImports(u.code)) queue.push({ from, fromPath, unit: u.id, imp });
  };
  want(null, path, [
    ...project.forms.map((f) => ({ id: f.id, code: f.doc.code })),
    ...project.modules.map((m) => ({ id: m.id, code: m.code })),
  ]);
  const problem = (w: Wanted, message: string) =>
    problems.push({
      from: w.from,
      unit: w.unit,
      line: w.imp.line,
      start: w.imp.start,
      end: w.imp.end,
      message,
    });
  while (queue.length) {
    const w = defined(queue.shift(), "queue.shift() must exist");
    const target = resolveLibraryPath(w.fromPath, w.imp.name);
    if (target === (w.from ?? path)) {
      problem(w, "A project cannot import itself.");
      continue;
    }
    if (w.from === null && !direct.includes(target)) direct.push(target);
    let lib = libraries.get(target);
    if (!lib && !failed.has(target)) {
      const text = await read(target);
      if (text === null) {
        failed.add(target);
        problem(w, `There is no project at ${target}.`);
        continue;
      }
      const made = parseLibrary(target, text);
      if ("error" in made) {
        failed.add(target);
        problem(w, made.error);
        continue;
      }
      lib = made;
      const parsed = lib.project;
      libraries.set(target, lib);
      // A UserControl another already names cannot be placed (the
      // registry keeps the first: the project's own, then the libraries in
      // the order they were reached), so the name is a problem, not a guess.
      for (const u of parsed.userControls) {
        const name = u.doc.form.name;
        if (project.userControls.some((x) => x.doc.form.name === name))
          problem(w, `${lib.title}'s ${name} has the name of this project's own UserControl.`);
        else {
          const first = [...libraries.values()].find(
            (other) => other !== lib && other.controls.some((x) => x.doc.form.name === name),
          );
          if (first) problem(w, `${lib.title}'s ${name} has the name of ${first.title}'s.`);
        }
      }
      // A UserControl whose class is not on its base class cannot compile:
      // say which, at the import that brought the library in.
      for (const u of parsed.userControls)
        if (runnableUserControlCode(u.doc.code, u.doc.form.name) === null)
          problem(
            w,
            `${lib.title}'s ${u.doc.form.name} must be declared \`class ${u.doc.form.name} is UserControl\`.`,
          );
      want(target, target, [
        ...parsed.modules.map((m) => ({ id: m.id, code: m.code })),
        ...parsed.userControls.map((u) => ({ id: u.id, code: u.doc.code })),
      ]);
    }
    if (!lib) continue;
    const missing = w.imp.names.filter((n) => !lib.classes.includes(n));
    if (missing.length)
      problem(
        w,
        `${lib.title} has no ${missing.join(", ")}: it exports ${lib.classes.length ? lib.classes.join(", ") : "no classes"}.`,
      );
  }
  const modules: Record<string, string> = {};
  for (const [p, lib] of libraries) {
    modules[p] = lib.source;
    const bases = libraryBaseSource(lib.project, p);
    if (bases !== null) modules[libraryBaseModule(p)] = bases;
  }
  return { libraries, direct, modules, problems };
}

/**
 * The libraries a program imports, as the files' texts by absolute path —
 * what Make App keeps with a made app, so the app runs the libraries it was
 * made with (a later edit to one reaches the app when it is made again).
 */
export async function snapshotLibraries(
  project: ProjectDoc,
  path: string,
  read: LibraryReader,
): Promise<{ texts: Record<string, string>; problems: readonly LibraryProblem[] }> {
  const texts: Record<string, string> = {};
  const { libraries, problems } = await resolveLibraries(project, path, async (p) => {
    const text = await read(p);
    if (text !== null) texts[p] = text;
    return text;
  });
  // Only what resolved: a file that was read but is not a project is a problem.
  for (const p of Object.keys(texts)) if (!libraries.has(p)) Reflect.deleteProperty(texts, p);
  return { texts, problems };
}

/** A record's libraries field: only its string entries. */
export function textRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
  return out;
}

function rewriteImports(
  project: ProjectDoc,
  fromPath: string,
  copies: ReadonlyMap<string, string>,
): ProjectDoc {
  const rewrite = (code: string) => {
    let updated = code;
    for (const imported of libraryImports(code).reverse()) {
      const target = copies.get(resolveLibraryPath(fromPath, imported.name));
      if (target)
        updated =
          updated.slice(0, imported.start) + wrenString(target) + updated.slice(imported.end);
    }
    return updated;
  };
  return {
    ...project,
    forms: project.forms.map((form) => ({
      ...form,
      doc: { ...form.doc, code: rewrite(form.doc.code) },
    })),
    modules: project.modules.map((module) => ({ ...module, code: rewrite(module.code) })),
    userControls: project.userControls.map((control) => ({
      ...control,
      doc: { ...control.doc, code: rewrite(control.doc.code) },
    })),
  };
}

/** Files for Save a Copy, with imports rebased onto the copied snapshot. */
export function editableInstalledCopy(
  body: string,
  sourcePath: string,
  libraryFolder: string,
  libraries: Readonly<Record<string, string>>,
): { body: string; libraries: ReadonlyMap<string, string> } {
  const copies = new Map<string, string>();
  Object.keys(libraries)
    .sort()
    .forEach((original, index) => {
      const name = original.slice(original.lastIndexOf("/") + 1);
      copies.set(original, `${libraryFolder}/${String(index + 1)} ${name}`);
    });
  const copiedLibraries = new Map<string, string>();
  for (const [original, copy] of copies) {
    const project = parseProject(defined(libraries[original], "required libraries[original]"));
    copiedLibraries.set(copy, serializeProject(rewriteImports(project, original, copies)));
  }
  const project = parseProject(body);
  return {
    body: serializeProject(rewriteImports(project, sourcePath, copies)),
    libraries: copiedLibraries,
  };
}

interface UnitCode {
  readonly id: string;
  readonly code: string;
}

/** A line of a library's module source, as its module and that module's own
 *  line (runtime errors name the library's path and a line in `source`). */
export function locateLibraryLine(
  lib: Library,
  line: number,
): { module: string; moduleId: string; line: number } | null {
  const at = locateLine(lib.units, line);
  return at ? { module: at.unit.name, moduleId: at.unit.id, line: at.line } : null;
}

/** Whether a module name is a library (a runtime frame in one). */
export { isLibraryImport as isLibraryModule } from "../module-names.ts";
/** An import's file as an absolute path, from the file that writes it. */
export { resolveLibraryPath } from "../module-names.ts";

/** A library's class by name (Go to Definition, hover). */
export function libraryClassUnit(lib: Library, className: string): string | null {
  for (const m of lib.project.modules) if (findClass(outline(m.code), className)) return m.id;
  return null;
}
