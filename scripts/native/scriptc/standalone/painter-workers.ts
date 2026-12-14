// Which painter-worker modules a packaged app can start. A canvas names its
// painter worker by URL (`canvasPainterWorker(canvas, new URL("./x.ts",
// import.meta.url))`, sdk/gui/canvas-surface.ts), and the worker loads that
// module when the canvas starts it. A packaged executable runs no code from
// disk, so the build compiles every such module into the app's painter
// worker (build-app.ts): the modules named by a `new URL("…", import.meta.url)`
// anywhere in the app's import graph that are programs for a painter worker
// (they reach sdk/gui/drawing-worker.ts, or serve one themselves, as the
// desktop's picture worker does) and that the app does not import itself.

import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript-api";
import { inspectImportGraph } from "../../../renderer/import-graph.mjs";
import { repository } from "./build.ts";

/** What a painter worker's program reaches: the app's API, or the runtime
 *  service a platform worker serves through directly. */
const PAINTER_PROGRAM = new Set([
  "sdk/gui/drawing-worker.ts",
  "sdk/platform/drawing/painter-worker-service.ts",
]);

const trusted = (name: string) =>
  name.startsWith("vendor/") || name.includes("node_modules/") || name.startsWith("../");

/** The repo-relative files `entries` reach through value imports, and
 *  where the graph could not be read. */
function valueGraph(entries: readonly string[], root: string) {
  const graph = inspectImportGraph({
    root,
    entries: [...entries],
    traverseTypeOnly: false,
    trusted,
  });
  return {
    files: graph.files.map((file) => file.replaceAll("\\", "/")),
    failures: graph.failures,
  };
}

/** The modules `file` names with `new URL("<relative>", import.meta.url)`,
 *  repo-relative (TypeScript and JavaScript modules only). */
export function moduleUrlsIn(file: string, source: string, root = repository): string[] {
  if (!source.includes("import.meta")) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL" &&
      node.arguments?.length === 2
    ) {
      const [path, base] = node.arguments;
      if (
        path &&
        base &&
        ts.isStringLiteralLike(path) &&
        path.text.startsWith(".") &&
        /\.(?:[cm]?[jt]s|tsx)$/.test(path.text) &&
        ts.isPropertyAccessExpression(base) &&
        ts.isMetaProperty(base.expression) &&
        base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        base.name.text === "url"
      )
        found.push(relative(root, resolve(root, dirname(file), path.text)).replaceAll("\\", "/"));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The painter-worker modules an app whose graph starts at `entries`
 *  (repo-relative: what build-app reads its service bindings from) can
 *  start, repo-relative and sorted. */
export function painterWorkerModules(entries: readonly string[], root = repository): string[] {
  const { files: graph, failures } = valueGraph(entries, root);
  // The app's own graph must be whole: a part it cannot read could name a
  // painter worker the package would then not carry.
  if (failures.length)
    throw new Error(`Cannot read ${entries.join(", ")}'s import graph:\n${failures.join("\n")}`);
  const imported = new Set(graph);
  const named = new Set<string>();
  for (const file of graph) {
    if (trusted(file) || !/\.(?:[cm]?[jt]s|tsx)$/.test(file)) continue;
    for (const url of moduleUrlsIn(file, readFileSync(join(root, file), "utf8"), root))
      if (!imported.has(url)) named.add(url);
  }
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
