// Which app programs a packaged desktop's app worker can run. An app whose
// manifest names a `worker` entry (`worker: new URL("./index.ts",
// import.meta.url).href`, sdk/system/apps/internal/app-registry-types.ts)
// runs its program in sdk/system/apps/internal/worker/app-worker.ts, which
// loads that entry by URL. A packaged executable runs no code from disk, so
// the build compiles every such entry into the app worker's own bundle
// (build-app.ts's `appWorkerEntry`, bun-app-worker.ts): one bundle, so the
// app's program shares the worker's toolkit and its bound host seams.
//
// A manifest is an object literal with a `module` thunk (the field every
// manifest has). Where such an object names its `worker` in a way the build
// cannot read, the build fails rather than ship an app whose worker fails at
// run time: the entry is named with the literal form (also through a `const`
// of one, with or without `.href`).
//
// The app worker loads one other module the same way: the Wren bindings
// bootstrap a `workerWren` app's worker starts with, which the desktop names
// in the worker's environment (`wrenBootstrapUrl: new URL(…,
// import.meta.url).href`). Every such definition is carried too; a
// `wrenBootstrapUrl` that only forwards one (`options.wrenBootstrapUrl ?? …`)
// is not a definition and is left alone.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { repository } from "./build.ts";
import {
  bare,
  constInitializers,
  MODULE,
  place,
  relativeModuleUrl,
  repoPath,
  trusted,
  valueGraph,
} from "./module-urls.ts";

/** A URL expression without a trailing `.href` (and parentheses, casts). */
function urlOf(node: ts.Expression): ts.Expression {
  const value = bare(node);
  return ts.isPropertyAccessExpression(value) && value.name.text === "href"
    ? bare(value.expression)
    : value;
}

/** The environment field naming the Wren bindings bootstrap module. */
const BOOTSTRAP = "wrenBootstrapUrl";

/** Whether an expression is a `new URL(…)`. */
function isNewUrl(node: ts.Expression): boolean {
  return (
    ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL"
  );
}

/** The name of an object literal's property, when it is a plain one. */
function propertyName(property: ts.ObjectLiteralElementLike): string | null {
  if (!property.name) return null;
  if (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))
    return property.name.text;
  return null;
}

/** What `file` says about app worker entries: the entries its manifests and
 *  Wren bootstrap definitions name (repo-relative), and the places whose
 *  entry it cannot read. */
export function readAppWorkerEntries(
  file: string,
  source: string,
  root = repository,
): { readonly entries: readonly string[]; readonly unreadable: readonly string[] } {
  const entries: string[] = [];
  const unreadable: string[] = [];
  const manifests = /\bworker\b/.test(source) && /\bmodule\b/.test(source);
  if (!manifests && !source.includes(BOOTSTRAP)) return { entries, unreadable };
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = constInitializers(tree);
  const named = (value: ts.Expression): string | null => {
    const url = relativeModuleUrl(urlOf(value));
    if (url !== null) return repoPath(file, url, root);
    const only = urlOf(value);
    if (!ts.isIdentifier(only)) return null;
    const values = constants.get(only.text);
    const single = values?.length === 1 ? values[0] : undefined;
    const literal = single && relativeModuleUrl(urlOf(single));
    return literal ? repoPath(file, literal, root) : null;
  };
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && propertyName(node) === BOOTSTRAP) {
      // A definition constructs the URL; a forward reads one from elsewhere.
      if (isNewUrl(urlOf(node.initializer))) {
        const entry = named(node.initializer);
        if (entry === null) unreadable.push(place(file, tree, node));
        else entries.push(entry);
      }
    }
    if (manifests && ts.isObjectLiteralExpression(node)) {
      const names = node.properties.map(propertyName);
      const worker = node.properties[names.indexOf("worker")];
      if (names.includes("module") && worker) {
        // `worker: entry` or `worker` (a shorthand naming a const).
        const value = ts.isPropertyAssignment(worker)
          ? worker.initializer
          : ts.isShorthandPropertyAssignment(worker)
            ? worker.name
            : null;
        const entry = value ? named(value) : null;
        if (entry === null) unreadable.push(place(file, tree, worker));
        else entries.push(entry);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { entries, unreadable };
}

/** The app worker entries an app whose graph starts at `entries` can run,
 *  repo-relative and sorted. Fails where a manifest names its entry in a way
 *  the build cannot read, or names one that does not exist. */
export function appWorkerEntries(entries: readonly string[], root = repository): string[] {
  const { files, failures } = valueGraph(entries, root);
  if (failures.length)
    throw new Error(`Cannot read ${entries.join(", ")}'s import graph:\n${failures.join("\n")}`);
  const programs = new Set<string>();
  const unreadable: string[] = [];
  for (const file of files) {
    if (trusted(file) || !MODULE.test(file)) continue;
    const reading = readAppWorkerEntries(file, readFileSync(join(root, file), "utf8"), root);
    for (const program of reading.entries) programs.add(program);
    unreadable.push(...reading.unreadable);
  }
  if (unreadable.length)
    throw new Error(
      "A packaged desktop carries only the app worker entries its build can read, and these " +
        "manifests name one it cannot: name the entry with " +
        '`worker: new URL("./index.ts", import.meta.url).href` (and a Wren bootstrap with ' +
        "`wrenBootstrapUrl: new URL(…, import.meta.url).href`).\n" +
        unreadable.join("\n"),
    );
  const absent = [...programs].filter((program) => !existsSync(join(root, program)));
  if (absent.length)
    throw new Error(`These app worker entries do not exist:\n${absent.sort().join("\n")}`);
  return [...programs].sort();
}
