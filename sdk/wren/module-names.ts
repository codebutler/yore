// How a program's `import` names a Wrench library (F12) — pure, no VFS.
//
// `import "Contacts.wrench" for Contacts` names another project by its VFS
// path, absolute or relative to the file that imports it: the program's own
// file for its code (Wren's module "main"), the library's own file for a
// library's code. The VM hands every import to the bridge's resolveModuleFn
// (vendor/wren/wren_host.c), which asks here: a `.wrench` name becomes its
// absolute, normalized path, so one library is one module however it was
// named, and a runtime error in it names the file. Any other name (`"std/json"`,
// `"gui/toolkit"`) is left as it is.
//
// A Wren import string cannot ask the filesystem where a folder is, so a
// library may also be named under a ROOT: `import "@libraries/Card
// Table.wrench" for CardTable` is the file `Card Table.wrench` in the folder
// registered as `libraries` (setImportRoots; sdk/wren/import-roots.ts
// registers the user's library folder). Roots are per realm: a Wren worker
// gets the page's in its init message. A name under a root nobody
// registered is left as written, so it fails to load naming itself.

/** The extension that makes an import a Wrench library. */
export const LIBRARY_EXTENSION = ".wrench";

/** Whether an import names a Wrench library. */
export function isLibraryImport(name: string): boolean {
  return name.toLowerCase().endsWith(LIBRARY_EXTENSION);
}

/** Where each `@<root>/` import prefix points, or a function asked each time. */
export type ImportRoots = Readonly<Record<string, string>>;

let rootSource: (() => ImportRoots) | null = null;

/**
 * Register this realm's import roots (`{ libraries: "/…/Libraries" }`), or a
 * function that answers them when an import is resolved; null forgets them.
 */
export function setImportRoots(roots: ImportRoots | (() => ImportRoots) | null): void {
  rootSource = roots === null ? null : typeof roots === "function" ? roots : () => roots;
}

/** This realm's import roots now; none when the source cannot answer. */
export function importRoots(): ImportRoots {
  if (!rootSource) return {};
  try {
    return rootSource();
  } catch {
    // A provider over an unbound filesystem (a headless test): no roots.
    return {};
  }
}

const ROOTED = /^@([A-Za-z][\w-]*)\/(.*)$/s;

/** A `@<root>/rest` name as its path under that root; the name itself when
 *  no root of that name is registered; null when it names no root. */
function underRoot(name: string): string | null {
  const m = ROOTED.exec(name);
  if (!m) return null;
  const root = importRoots()[m[1] ?? ""];
  if (root === undefined) return name;
  return normalizePath(`${root}/${normalizePath(m[2] ?? "")}`);
}

/** A VFS path with `.` and `..` resolved and repeated slashes folded. */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

/** The folder a file is in. */
export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

/** `name` as written in `fromFile`, as an absolute path. */
export function resolveLibraryPath(fromFile: string, name: string): string {
  const rooted = underRoot(name);
  if (rooted !== null) return rooted;
  return normalizePath(name.startsWith("/") ? name : `${folderOf(fromFile)}/${name}`);
}

/**
 * The module an import names: a library's absolute path, or null to keep the
 * name as written. `importer` is the importing module's (already resolved)
 * name — "main" for the program's own code — and `mainPath` the program's
 * file, which a relative import from "main" is resolved against. Without a
 * `mainPath` a relative library import stays as written (and fails to load).
 */
export function resolveModuleName(
  importer: string,
  name: string,
  mainPath: string | undefined,
): string | null {
  if (!isLibraryImport(name)) return null;
  const rooted = underRoot(name);
  if (rooted !== null) return rooted === name ? null : rooted;
  if (name.startsWith("/")) return normalizePath(name);
  const from = isLibraryImport(importer) ? importer : mainPath;
  return from ? resolveLibraryPath(from, name) : null;
}

/**
 * `path` named under the registered root it is in (`/…/Libraries/Card
 * Table.wrench` → `@libraries/Card Table.wrench`), or `path` itself when it
 * is under none: the name that reaches the same file in another realm,
 * whose roots are elsewhere (a packaged app carrying a program's libraries).
 */
export function rootedName(path: string): string {
  for (const [name, root] of Object.entries(importRoots())) {
    const folder = normalizePath(root);
    if (folder !== "/" && path.startsWith(folder + "/"))
      return `@${name}/${path.slice(folder.length + 1)}`;
  }
  return path;
}

/** Runs `run` with this realm's import roots set to `roots`, then gives back
 *  the ones it had (a build resolving a program away from any desktop). The
 *  roots are the realm's while `run` awaits, so nothing else may resolve an
 *  import meanwhile: one build to a process. */
export async function withImportRoots<T>(roots: ImportRoots, run: () => Promise<T>): Promise<T> {
  const previous = rootSource;
  rootSource = () => roots;
  try {
    return await run();
  } finally {
    rootSource = previous;
  }
}
