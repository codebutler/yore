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
// What a library exports is its MODULES: their code, as one Wren module whose
// name is the library's absolute path (the bridge's resolveModuleFn makes every
// spelling of the path that one name, sdk/wren/module-names.ts). A library's
// forms are for running it on its own; they compile against the importing
// program's form runtime, which a library does not have, so they are not
// exported. (F15's UserControls will be: `Library.controls`.)
//
// The VM loads modules synchronously, and reading a file is not, so the run
// resolves every library first — its imports, their imports — and hands the
// VM their sources by path (createVM's `modules`).

import { tokenize } from "../outline.ts";
import { findClass, outline } from "./code-model.ts";
import { isLibraryImport, resolveLibraryPath } from "../module-names.ts";
import {
  locateLine,
  parseProject,
  projectSource,
  type ProjectDoc,
  type ProjectSource,
  type SourceUnit,
} from "./project-model.ts";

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

/** Every library import in one file's code, in order. */
export function libraryImports(code: string): LibraryImport[] {
  const tokens = tokenize(code);
  const out: LibraryImport[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i]!;
    const path = tokens[i + 1]!;
    if (t.text !== "import" || path.kind !== "string") continue;
    const name = path.text.slice(1, -1);
    if (!isLibraryImport(name)) continue;
    const names: string[] = [];
    let j = i + 2;
    if (tokens[j]?.text === "for") {
      j++;
      while (j < tokens.length && tokens[j]!.line === t.line) {
        const tok = tokens[j]!;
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

/** A library's code as the VM compiles it: every module, in order, one text
 *  (its forms are not exported). */
export function librarySource(project: ProjectDoc): ProjectSource {
  return projectSource({ ...project, forms: [] });
}

/** The class names a library exports: every class its modules declare. */
export function libraryClasses(project: ProjectDoc): string[] {
  return project.modules.flatMap((m) => outline(m.code).classes.map((c) => c.name));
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
  /** Its UserControls, for the Toolbox (F15; none yet). */
  readonly controls: readonly string[];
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
    const w = queue.shift()!;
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
      let parsed: ProjectDoc;
      try {
        parsed = parseProject(text);
      } catch (error) {
        failed.add(target);
        problem(w, `${target} is not a Wrench project it can use: ${(error as Error).message}`);
        continue;
      }
      const { source, units } = librarySource(parsed);
      lib = {
        path: target,
        title: parsed.project.name || stem(target),
        project: parsed,
        source,
        units,
        classes: libraryClasses(parsed),
        controls: [],
      };
      libraries.set(target, lib);
      want(
        target,
        target,
        parsed.modules.map((m) => ({ id: m.id, code: m.code })),
      );
    }
    if (!lib) continue;
    const missing = w.imp.names.filter((n) => !lib.classes.includes(n));
    if (missing.length)
      problem(
        w,
        `${lib.title} has no ${missing.join(", ")}: it declares ${lib.classes.length ? lib.classes.join(", ") : "no classes"} in its modules.`,
      );
  }
  const modules: Record<string, string> = {};
  for (const [p, lib] of libraries) modules[p] = lib.source;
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
  for (const p of Object.keys(texts)) if (!libraries.has(p)) delete texts[p];
  return { texts, problems };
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
