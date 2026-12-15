// Which painter-worker modules a packaged app can start. A canvas names its
// painter worker by URL (`canvasPainterWorker(canvas, new URL("./x.ts",
// import.meta.url))`, sdk/gui/canvas-surface.ts), and the worker loads that
// module when the canvas starts it. A packaged executable runs no code from
// disk, so the build compiles every such module into the app's painter
// worker (build-app.ts): the modules named by a `new URL("…", import.meta.url)`
// anywhere in the app's import graph that are programs for a painter worker
// (they reach sdk/gui/drawing-worker.ts, or serve one themselves, as the
// desktop's picture worker does) and that the app does not import itself.
//
// Where the build cannot read which program a painter worker is started
// with, it fails rather than ship an app whose canvas fails at run time:
// every call that starts one must name its program with that literal form,
// or hand on a URL its own caller gave it (a helper such as
// sdk/lib/toy-shell.ts), whose caller is then read the same way.

import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  trusted,
  urlsIn,
  valueGraph,
} from "./module-urls.ts";

/** What a painter worker's program reaches: the app's API, or the runtime
 *  service a platform worker serves through directly. */
const PAINTER_PROGRAM = new Set([
  "sdk/gui/drawing-worker.ts",
  "sdk/platform/drawing/painter-worker-service.ts",
]);

/** The calls that start a painter worker, and which argument is its URL. */
const STARTS: Readonly<Record<string, number>> = {
  canvasPainterWorker: 1,
  spawnPainterWorker: 0,
  painterWorker: 0,
  "#painterWorker": 0,
};

/** The modules `file` names with `new URL("<relative>", import.meta.url)`,
 *  repo-relative and without a query (TypeScript and JavaScript modules
 *  only). */
export function moduleUrlsIn(file: string, source: string, root = repository): string[] {
  return urlsIn(file, source, root).modules;
}

/** Whether a module is a painter program: its graph reaches the painter
 *  worker's API. Read only far enough to see that (other workers may load
 *  code by computed names, as an engine's worker does). */
function isPainterProgram(module: string, root = repository): boolean {
  return valueGraph([module], root).files.some((file) => PAINTER_PROGRAM.has(file));
}

/** Where `file` starts a painter worker with a program the build cannot
 *  read: `file:line: text`. A call names its program literally
 *  (`new URL("./x.ts", import.meta.url)`, also through a `const` of this
 *  file), or hands on a parameter of its own (its callers are read). */
export function unreadablePainterStarts(file: string, source: string): string[] {
  if (!/painterWorker|PainterWorker/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = constInitializers(tree);
  const literal = (node: ts.Expression): boolean => relativeModuleUrl(bare(node)) !== null;
  const readable = (argument: ts.Expression): boolean => {
    if (literal(argument)) return true;
    const root = chainRoot(argument);
    if (!root) return false;
    if (parameterOwner(root.text, argument)) return true;
    const values = bare(argument) === root ? constants.get(root.text) : undefined;
    return values?.length === 1 && values[0] !== undefined && literal(values[0]);
  };
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      const index = name === null ? undefined : STARTS[name];
      const argument = index === undefined ? undefined : node.arguments[index];
      if (argument && !readable(argument)) found.push(place(file, tree, node));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The painter-worker modules an app whose graph starts at `entries` can
 *  start, repo-relative and sorted. `entries` are everything its executable
 *  carries on its main thread that is not the shell's (build-app: the
 *  package's entries and the service bindings they reach). Fails where a
 *  painter worker is started with a program it cannot read. */
export function painterWorkerModules(entries: readonly string[], root = repository): string[] {
  const { files: graph, failures } = valueGraph(entries, root);
  // The app's own graph must be whole: a part it cannot read could name a
  // painter worker the package would then not carry.
  if (failures.length)
    throw new Error(`Cannot read ${entries.join(", ")}'s import graph:\n${failures.join("\n")}`);
  // A module the app imports is no program of a worker's (importing a
  // program would serve it on the page, which fails): a worker its manifest
  // names (`worker: new URL("./index.ts", import.meta.url)`), for one.
  const imported = new Set(graph);
  const named = new Set<string>();
  const unreadable: string[] = [];
  for (const file of graph) {
    if (trusted(file) || !MODULE.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8");
    unreadable.push(...unreadablePainterStarts(file, source));
    for (const url of moduleUrlsIn(file, source, root)) if (!imported.has(url)) named.add(url);
  }
  if (unreadable.length)
    throw new Error(
      "A packaged app carries only the painter programs its build can read, and these " +
        "start one it cannot: name the program with " +
        '`new URL("./program.ts", import.meta.url)` where the worker starts.\n' +
        unreadable.join("\n"),
    );
  return [...named].filter((module) => isPainterProgram(module, root)).sort();
}
