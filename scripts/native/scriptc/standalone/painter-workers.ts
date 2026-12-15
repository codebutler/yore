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
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript-api";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import { repository } from "./build.ts";
import { modulePath } from "./painter-program-path.ts";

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

const MODULE = /\.(?:[cm]?[jt]s|tsx)$/;

const trusted = (name: string) =>
  name.startsWith("vendor/") || name.includes("node_modules/") || name.startsWith("../");

/** The repo-relative files `entries` reach through value imports, and
 *  where the graph could not be read. A built-in module (`node:fs`) holds
 *  no app code, so it is no gap. */
function valueGraph(entries: readonly string[], root: string) {
  const graph = inspectImportGraph({
    root,
    entries: [...entries],
    traverseTypeOnly: false,
    trusted,
  });
  return {
    files: graph.files.map((file) => file.replaceAll("\\", "/")),
    failures: graph.failures.filter(
      (failure) => !/: unresolved dependency (?:node|bun):\S+$/.test(failure),
    ),
  };
}

/** `new URL("<relative>", import.meta.url)`'s literal, or null. */
function relativeModuleUrl(node: ts.Node): string | null {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== "URL" ||
    node.arguments?.length !== 2
  )
    return null;
  const [path, base] = node.arguments;
  if (
    !path ||
    !base ||
    !ts.isStringLiteralLike(path) ||
    !path.text.startsWith(".") ||
    !ts.isPropertyAccessExpression(base) ||
    !ts.isMetaProperty(base.expression) ||
    base.expression.keywordToken !== ts.SyntaxKind.ImportKeyword ||
    base.name.text !== "url"
  )
    return null;
  return path.text;
}

const repoPath = (file: string, url: string, root: string) =>
  relative(root, resolve(root, dirname(file), modulePath(url))).replaceAll("\\", "/");

/** The modules `file` names with `new URL("<relative>", import.meta.url)`,
 *  repo-relative and without a query (TypeScript and JavaScript modules
 *  only). */
export function moduleUrlsIn(file: string, source: string, root = repository): string[] {
  if (!source.includes("import.meta")) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const url = relativeModuleUrl(node);
    if (url !== null && MODULE.test(modulePath(url))) found.push(repoPath(file, url, root));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The expression an argument is, without parentheses or type assertions. */
function bare(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) current = current.expression;
    else if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current))
      current = current.expression;
    else if (ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current))
      current = current.expression;
    else return current;
  }
}

/** The names a function's parameters bind, destructured ones included. */
function parameterNames(fn: ts.SignatureDeclaration): Set<string> {
  const names = new Set<string>();
  const add = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else
      for (const element of name.elements) if (!ts.isOmittedExpression(element)) add(element.name);
  };
  for (const parameter of fn.parameters) add(parameter.name);
  return names;
}

/** Whether `name`, used at `at`, is a parameter of a function around it. */
function isParameter(name: string, at: ts.Node): boolean {
  for (let node: ts.Node = at; !ts.isSourceFile(node); node = node.parent)
    if (ts.isFunctionLike(node) && parameterNames(node).has(name)) return true;
  return false;
}

/** The identifier a property chain starts from (`options.worker` → `options`). */
function chainRoot(node: ts.Expression): ts.Identifier | null {
  let current = bare(node);
  while (ts.isPropertyAccessExpression(current)) current = bare(current.expression);
  return ts.isIdentifier(current) ? current : null;
}

/** Where `file` starts a painter worker with a program the build cannot
 *  read: `file:line: text`. A call names its program literally
 *  (`new URL("./x.ts", import.meta.url)`, also through a `const` of this
 *  file), or hands on a parameter of its own (its callers are read). */
export function unreadablePainterStarts(file: string, source: string): string[] {
  if (!/painterWorker|PainterWorker/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression[]>();
  const collect = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      node.parent.flags & ts.NodeFlags.Const
    )
      constants.set(node.name.text, [...(constants.get(node.name.text) ?? []), node.initializer]);
    ts.forEachChild(node, collect);
  };
  collect(tree);
  const literal = (node: ts.Expression): boolean => {
    const url = relativeModuleUrl(bare(node));
    return url !== null && MODULE.test(modulePath(url));
  };
  const readable = (argument: ts.Expression): boolean => {
    if (literal(argument)) return true;
    const root = chainRoot(argument);
    if (!root) return false;
    if (isParameter(root.text, argument)) return true;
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
      if (argument && !readable(argument)) {
        const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
        found.push(`${file}:${String(line)}: ${node.getText(tree).replace(/\s+/g, " ")}`);
      }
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
  return (
    [...named]
      // A named module's graph needs only to be read far enough to see that
      // it is a painter program (other workers may load code by computed
      // names, as an engine's worker does).
      .filter((module) =>
        valueGraph([module], root).files.some((file) => PAINTER_PROGRAM.has(file)),
      )
      .sort()
  );
}
