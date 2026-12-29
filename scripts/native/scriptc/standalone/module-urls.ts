// What a packaged app's build reads from its source: its value import graph,
// and the files its modules name with `new URL("./x", import.meta.url)`. An
// executable runs no code from disk and finds no file its bundle does not
// carry, so the build reads these names to choose what it compiles in (the
// painter programs, painter-workers.ts; the module workers,
// module-workers.ts) and what it stages beside the executable (the data
// files, module-workers.ts's `namedFiles`).

import { dirname, relative, resolve } from "node:path";
import ts from "typescript-api";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import { modulePath } from "./painter-program-path.ts";

/** A JavaScript or TypeScript module's path. */
export const MODULE = /\.(?:[cm]?[jt]s|tsx)$/;

/** Code the build does not read: vendored, installed, or outside the
 *  repository. */
export const trusted = (name: string) =>
  name.startsWith("vendor/") || name.includes("node_modules/") || name.startsWith("../");

/** The repo-relative files `entries` reach through value imports, and
 *  where the graph could not be read. A built-in module (`node:fs`) holds
 *  no app code, so it is no gap. */
export function valueGraph(entries: readonly string[], root: string) {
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

/** Whether `text` is a relative URL reference: "./x", "../x", or a bare
 *  "x" (Emscripten's glue names its wasm and its pthread program so). An
 *  absolute path, a scheme ("data:", "https:") or a fragment is not. */
export function isRelativeReference(text: string): boolean {
  return text !== "" && !/^[/?#]/.test(text) && !/^[a-z][a-z0-9+.-]*:/i.test(text);
}

/** The path of a `new URL(path, import.meta.url)`, or null. */
function modulesOwnUrl(node: ts.Node): ts.Expression | null {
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
    !ts.isPropertyAccessExpression(base) ||
    !ts.isMetaProperty(base.expression) ||
    base.expression.keywordToken !== ts.SyntaxKind.ImportKeyword ||
    base.name.text !== "url"
  )
    return null;
  return path;
}

/** `new URL("<relative>", import.meta.url)`'s literal, or null. */
export function relativeUrl(node: ts.Node): string | null {
  const path = modulesOwnUrl(node);
  return path && ts.isStringLiteralLike(path) && isRelativeReference(path.text) ? path.text : null;
}

/** The folder of a file named at run time
 *  (`new URL(`./icons/${id}.png`, import.meta.url)` → `./icons/`), or null. */
function relativeFolderUrl(node: ts.Node): string | null {
  const path = modulesOwnUrl(node);
  if (!path || !ts.isTemplateExpression(path) || !path.head.text.startsWith(".")) return null;
  return path.head.text.slice(0, path.head.text.lastIndexOf("/") + 1) || null;
}

/** `new URL("<relative module>", import.meta.url)`'s literal, or null. */
export function relativeModuleUrl(node: ts.Node): string | null {
  const url = relativeUrl(node);
  return url !== null && MODULE.test(modulePath(url)) ? url : null;
}

/** The repo-relative path `url` names from `file`, without a query. */
export const repoPath = (file: string, url: string, root: string) =>
  relative(root, resolve(root, dirname(file), modulePath(url))).replaceAll("\\", "/");

/** The files `file` names with `new URL("<relative>", import.meta.url)`,
 *  repo-relative and without a query: `modules` (TypeScript and JavaScript)
 *  and `others` (data, wasm, folders). A name made at run time is its whole
 *  folder: which of its files the code reads is not in the source. */
export function urlsIn(file: string, source: string, root: string) {
  const modules: string[] = [];
  const others: string[] = [];
  if (!source.includes("import.meta")) return { modules, others };
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    const url = relativeUrl(node);
    if (url !== null)
      (MODULE.test(modulePath(url)) ? modules : others).push(repoPath(file, url, root));
    const folder = relativeFolderUrl(node);
    if (folder !== null) others.push(repoPath(file, folder, root));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { modules, others };
}

/** The modules `file` imports by a URL it makes at run time
 *  (`import(new URL("sdk/x.ts", base).href)`, a classic worker's only way to
 *  load one), repo-relative: a bare path is from the site's root. A bundle
 *  cannot carry these, so where the code runs from disk they are staged with
 *  what they import. */
export function runTimeImportsIn(file: string, source: string, root: string): string[] {
  const found: string[] = [];
  if (!source.includes("import(")) return found;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      let made = node.arguments[0];
      if (made && ts.isPropertyAccessExpression(made) && made.name.text === "href")
        made = made.expression;
      const path =
        made &&
        ts.isNewExpression(made) &&
        ts.isIdentifier(made.expression) &&
        made.expression.text === "URL"
          ? made.arguments?.[0]
          : undefined;
      if (path && ts.isStringLiteralLike(path) && MODULE.test(path.text))
        found.push(path.text.startsWith(".") ? repoPath(file, path.text, root) : path.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The expression an argument is, without parentheses or type assertions. */
export function bare(node: ts.Expression): ts.Expression {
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

/** The function around `at` one of whose parameters binds `name`, or null. */
export function parameterOwner(name: string, at: ts.Node): ts.SignatureDeclaration | null {
  for (let node: ts.Node = at; !ts.isSourceFile(node); node = node.parent)
    if (ts.isFunctionLike(node) && parameterNames(node).has(name)) return node;
  return null;
}

/** The identifier a property chain starts from (`options.worker` → `options`). */
export function chainRoot(node: ts.Expression): ts.Identifier | null {
  let current = bare(node);
  while (ts.isPropertyAccessExpression(current)) current = bare(current.expression);
  return ts.isIdentifier(current) ? current : null;
}

/** Each `const` of `tree` by name, with every initializer it has (a name
 *  declared twice has two, so it names no one value). */
export function constInitializers(tree: ts.SourceFile): Map<string, ts.Expression[]> {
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
  return constants;
}

/** `file:line: text` for `node`, as a build error lists a place. */
export function place(file: string, tree: ts.SourceFile, node: ts.Node): string {
  const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  return `${file}:${String(line)}: ${node.getText(tree).replace(/\s+/g, " ")}`;
}
