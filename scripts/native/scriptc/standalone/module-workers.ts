// Which module workers a packaged app can start, and which data files its
// code names. A module worker is started by URL (`new Worker(new URL("./x.ts",
// import.meta.url), { type: "module" })`, or `createModuleWorker(url)`,
// sdk/platform/make-worker.ts, whose unbound default is that same call). A
// packaged executable runs no code from disk, so the build compiles each such
// program into the executable as an entry of its own (build-app.ts) and
// rewrites the URL that names it to that entry (compiled-resource-paths.mjs):
// whatever then starts the worker with that URL starts the compiled program.
//
// The programs are read where a worker starts: the URL argument of a
// `new Worker(…)` or a `createModuleWorker(…)` call names its program with the
// literal form (also through a `const` of one), or hands on a parameter of
// the function around it. A module URL handed to a function that is itself
// a parameter (a worker factory passed in) is a program too. That function then starts workers too, so the
// literal URLs its callers pass (and a literal default of the parameter) are
// programs as well; its callers are read the same way. A start whose program
// the build cannot read fails the build rather than ship an app whose worker
// fails at run time. A start from an object URL (`URL.createObjectURL(…)`,
// directly or through a `const`) runs code its own module made at run time:
// there is no program to carry, so it is listed, not refused (an executable
// compiled ahead of time interprets that code). Each program's own graph is read too: a worker may start
// workers and name files of its own.
//
// The same reading finds the data files (JSON, wasm, …) and folders the
// app's code and its workers' name with `new URL("./x.json",
// import.meta.url)`: the executable's modules read them from the bundle's
// resources (`Contents/Resources/app`, where the rewritten URL points), so
// the build stages them there, a folder whole. So does a vendored module
// the code names that way (`new URL("../../vendor/x/x.js", import.meta.url)`)
// without starting a worker with it: such code is read and evaluated at run
// time (a runtime bundle, an audio worklet's module), so it is data to the
// executable.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript-api";
import { repository } from "./build.ts";
import {
  bare,
  chainRoot,
  constInitializers,
  MODULE,
  parameterOwner,
  place,
  relativeModuleUrl,
  repoPath,
  trusted,
  urlsIn,
  valueGraph,
} from "./module-urls.ts";

/** The calls that start a module worker or name a module one imports, and which
 *  argument is its URL (`new Worker`'s is its first). */
const STARTS: ReadonlyMap<string, number> = new Map([
  ["createModuleWorker", 0],
  ["workerModule", 0],
]);

/** What one file says about module workers: the programs it names where
 *  one starts, the functions of its that hand a URL on to a start (by name,
 *  with that parameter's index), and the starts whose program it does not
 *  name. */
export interface WorkerStartReading {
  readonly programs: readonly string[];
  readonly forwarders: ReadonlyMap<string, number>;
  readonly unreadable: readonly string[];
  /** Starts from an object URL: code made at run time (`file:line: text`). */
  readonly runtime: readonly string[];
}

/** Whether `node` is a `URL.createObjectURL(…)` call. */
function objectUrl(node: ts.Expression): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "createObjectURL" &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "URL"
  );
}

/** The name a function is called by: its own, or that of the variable,
 *  property or parameter it is the value of. */
function functionName(fn: ts.SignatureDeclaration): string | null {
  if (
    (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn)) &&
    fn.name &&
    (ts.isIdentifier(fn.name) || ts.isPrivateIdentifier(fn.name))
  )
    return fn.name.text;
  const holder = fn.parent;
  if (
    (ts.isVariableDeclaration(holder) ||
      ts.isPropertyAssignment(holder) ||
      ts.isPropertyDeclaration(holder) ||
      ts.isParameter(holder)) &&
    holder.initializer === fn &&
    ts.isIdentifier(holder.name)
  )
    return holder.name.text;
  return null;
}

/** Where `file` starts module workers (`starts`: the calls that do, by
 *  name, beside `new Worker`). */
export function readWorkerStarts(
  file: string,
  source: string,
  root = repository,
  starts: ReadonlyMap<string, number> = STARTS,
): WorkerStartReading {
  const programs: string[] = [];
  const forwarders = new Map<string, number>();
  const unreadable: string[] = [];
  const runtime: string[] = [];
  if (!/Worker/.test(source) && ![...starts.keys()].some((name) => source.includes(name)))
    return { programs, forwarders, unreadable, runtime };
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = constInitializers(tree);
  /** The program a URL expression names literally (or through a `const`). */
  const named = (node: ts.Expression): string | null => {
    const value = bare(node);
    const url = relativeModuleUrl(value);
    if (url !== null) return repoPath(file, url, root);
    if (!ts.isIdentifier(value)) return null;
    const values = constants.get(value.text);
    const only = values?.length === 1 ? values[0] : undefined;
    const literal = only && relativeModuleUrl(bare(only));
    return literal ? repoPath(file, literal, root) : null;
  };
  /** Whether a URL expression is an object URL, or a `const` of one. */
  const madeAtRunTime = (node: ts.Expression): boolean => {
    const value = bare(node);
    if (objectUrl(value)) return true;
    if (!ts.isIdentifier(value)) return false;
    const values = constants.get(value.text);
    return !!values?.length && values.every((each) => objectUrl(bare(each)));
  };
  /** Reads one start's URL argument. */
  const read = (start: ts.Node, argument: ts.Expression) => {
    const program = named(argument);
    if (program !== null) {
      programs.push(program);
      return;
    }
    if (madeAtRunTime(argument)) {
      runtime.push(place(file, tree, start));
      return;
    }
    const chain = chainRoot(argument);
    const owner = chain && parameterOwner(chain.text, argument);
    if (!chain || !owner) {
      unreadable.push(place(file, tree, start));
      return;
    }
    // A parameter: the function hands its caller's URL on.
    owner.parameters.forEach((parameter, index) => {
      if (ts.isIdentifier(parameter.name)) {
        if (parameter.name.text !== chain.text) return;
        if (parameter.initializer) {
          const fallback = named(parameter.initializer);
          if (fallback !== null) programs.push(fallback);
        }
        const name = functionName(owner);
        // The URL itself, not a property of it: the callers' argument is
        // the URL (an anonymous function's callers cannot be found).
        if (name !== null && bare(argument) === chain) forwarders.set(name, index);
        return;
      }
      // A destructured option (`{ workerUrl = WORKER_URL }`): its default.
      const visitBinding = (binding: ts.BindingName) => {
        if (ts.isIdentifier(binding)) return;
        for (const element of binding.elements) {
          if (ts.isOmittedExpression(element)) continue;
          if (ts.isIdentifier(element.name) && element.name.text === chain.text) {
            const fallback = element.initializer && named(element.initializer);
            if (fallback) programs.push(fallback);
          } else visitBinding(element.name);
        }
      };
      visitBinding(parameter.name);
    });
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Worker" &&
      node.arguments?.[0]
    )
      read(node, node.arguments[0]);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      const index = name === null ? undefined : starts.get(name);
      const argument = index === undefined ? undefined : node.arguments[index];
      if (argument) read(node, argument);
      else {
        // A factory handed in as a parameter (`create(new URL("./x.ts",
        // import.meta.url))`, renderer-worker-web-bindings.ts's): what it
        // starts is up to its caller, and a module it is handed by URL is a
        // program the caller's worker may run.
        const root = chainRoot(callee);
        if (root && parameterOwner(root.text, node))
          for (const each of node.arguments) {
            const program = named(each);
            if (program !== null) programs.push(program);
          }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { programs, forwarders, unreadable, runtime };
}

/** What a packaged app's executable carries for its workers. */
export interface PackagedWorkers {
  /** The module-worker programs it can start, repo-relative and sorted. */
  readonly programs: readonly string[];
  /** The data files its code names (vendored modules it loads by URL
   *  included), repo-relative and sorted: staged in its resources. */
  readonly files: readonly string[];
  /** The folders its code names (vendor/macintalk/, whose reader opens the
   *  names its manifest lists), each with every file under it: staged in
   *  its resources whole. */
  readonly folders: readonly NamedFolder[];
}

/** A folder an app's code names, and what staging it carries. */
export interface NamedFolder {
  /** Repo-relative, no trailing slash. */
  readonly path: string;
  /** Every file under it, repo-relative and sorted (dot files left out). */
  readonly files: readonly string[];
  readonly bytes: number;
}

/** Whether `folder` holds `file` (or is the repository root). */
function holds(folder: string, file: string): boolean {
  return folder === "" || file.startsWith(`${folder}/`);
}

/** `folder` with every file under it. */
export function folderContents(folder: string, root: string): NamedFolder {
  const files: string[] = [];
  let bytes = 0;
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const path = relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    if (path.split("/").some((part) => part.startsWith("."))) continue;
    files.push(path);
    bytes += statSync(join(root, path)).size;
  }
  return { path: folder, files: files.sort(), bytes };
}

/** The module workers and named data files of an app whose graph starts
 *  at `entries` (build-app: the package's entries and the service bindings
 *  they reach), with `alsoRead` (its painter programs) read the same way.
 *  Fails where a worker starts with a program the build cannot read, where
 *  a named data file is missing, and where the app's own graph cannot be
 *  read whole. A worker's graph is read as far as it can be: a worker may
 *  load code by a computed name (an engine's worker loads its glue so),
 *  which no build can carry and the worker answers for at run time. */
export function packagedWorkers(
  entries: readonly string[],
  alsoRead: readonly string[] = [],
  root = repository,
): PackagedWorkers {
  const starts = new Map(STARTS);
  const programs = new Set<string>();
  const files = new Set<string>();
  const folders = new Set<string>();
  const missing = new Set<string>();
  const vendored = new Set<string>();
  const own = valueGraph(entries, root);
  // The app's own graph must be whole: a part it cannot read could start a
  // worker the package would then not carry.
  if (own.failures.length)
    throw new Error(
      `Cannot read ${entries.join(", ")}'s import graph:\n${own.failures.join("\n")}`,
    );
  /** A vendored module the program runs as code (an engine's glue it
   *  imports, a program a worker runs): the workers it starts by a name the
   *  build can read (Emscripten's pthreads, the glue itself) are programs,
   *  and the files it names that exist are staged. Its own graph is not
   *  read; a start it makes by a computed name, and a name it tries in
   *  case another is missing (ghostty's "../ghostty-vt.wasm"), are the
   *  engine's own business. */
  const readVendoredCode = (file: string) => {
    const source = readFileSync(join(root, file), "utf8");
    if (!source.includes("import.meta")) return;
    for (const program of readWorkerStarts(file, source, root, starts).programs)
      programs.add(program);
    for (const other of urlsIn(file, source, root).others)
      if (existsSync(join(root, other)) && statSync(join(root, other)).isFile()) files.add(other);
  };
  // A forwarder found in one file makes callers in files already read
  // starts too, so the reading repeats until it finds nothing new.
  for (;;) {
    const before = `${String(starts.size)}/${String(programs.size)}`;
    const unreadable = new Set<string>();
    const graph = new Set(own.files);
    const workers = [...alsoRead, ...programs];
    if (workers.length) for (const file of valueGraph(workers, root).files) graph.add(file);
    for (const file of graph) {
      if (!MODULE.test(file)) continue;
      if (trusted(file)) {
        if (file.startsWith("vendor/")) readVendoredCode(file);
        continue;
      }
      const source = readFileSync(join(root, file), "utf8");
      const reading = readWorkerStarts(file, source, root, starts);
      for (const program of reading.programs) programs.add(program);
      for (const [name, index] of reading.forwarders)
        if (!starts.has(name)) starts.set(name, index);
      for (const place of reading.unreadable) unreadable.add(place);
      const named = urlsIn(file, source, root);
      for (const module of named.modules)
        if (module.startsWith("vendor/")) {
          if (!existsSync(join(root, module))) missing.add(`${module} (named in ${file})`);
          else vendored.add(module);
        }
      for (const other of named.others) {
        if (!existsSync(join(root, other))) missing.add(`${other} (named in ${file})`);
        else if (statSync(join(root, other)).isFile()) files.add(other);
        // A folder is a base the code reads names under, and which names it
        // reads is not in the source, so all of it goes. A folder holding
        // the module that names it is the site's root (or the module's
        // own), a base for paths named elsewhere: never the whole of it.
        else if (!holds(other, file)) folders.add(other);
      }
    }
    if (`${String(starts.size)}/${String(programs.size)}` !== before) continue;
    if (unreadable.size)
      throw new Error(
        "A packaged app carries only the module workers its build can read, and these " +
          "start one it cannot: name the program with " +
          '`new URL("./program.ts", import.meta.url)` where the worker starts.\n' +
          [...unreadable].sort().join("\n"),
      );
    const absent = [...programs].filter((program) => !existsSync(join(root, program)));
    if (absent.length)
      throw new Error(`These module workers' programs do not exist:\n${absent.sort().join("\n")}`);
    if (missing.size)
      throw new Error(`The app names files that do not exist:\n${[...missing].sort().join("\n")}`);
    const folderPaths = [...folders].sort();
    for (const module of vendored)
      if (!programs.has(module) && !folderPaths.some((folder) => holds(folder, module)))
        files.add(module);
    return {
      programs: [...programs].sort(),
      files: [...files].sort(),
      folders: folderPaths.map((folder) => folderContents(folder, root)),
    };
  }
}

/** The file name a program's compiled entry has in the executable: flat
 *  (every entry sits at the executable's module root) and unique per
 *  program. */
export function moduleWorkerEntryName(program: string): string {
  return `worker~${program.replace(/\.[^./]+$/, "").replaceAll("/", "~")}.mjs`;
}
