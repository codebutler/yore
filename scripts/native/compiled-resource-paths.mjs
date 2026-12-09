/** @import { BunPlugin } from "bun" */
import ts from "typescript-api";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, relative, sep } from "node:path";

// Bundling changes import.meta.url to the bundle URL. Preserve each source
// module's resource base without baking the build machine's checkout into it.
/** @param {string} source @param {string} filename @param {string} relativePath */ export function rewriteResourcePaths(
  source,
  filename,
  relativePath,
) {
  if (!source.includes("import.meta")) return source;
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  /** @type {[number,number,string][]} */
  const edits = [];
  // TypeScript sources type the global, so a build that type-checks them
  // (Bun's --compile --aot) accepts the rewritten code.
  const resources = /\.[cm]?tsx?$/.test(filename)
    ? '(globalThis as unknown as Record<symbol, string>)[Symbol.for("yore.packaged.resources")]'
    : 'globalThis[Symbol.for("yore.packaged.resources")]';
  const url = `new URL(${JSON.stringify(relativePath)}, ${resources})`;
  /** @param {ts.Node} node */
  function visit(node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
    ) {
      const key = node.name.text;
      if (key === "url") edits.push([node.getStart(tree), node.end, `${url}.href`]);
      else if (key === "dir" || key === "path") {
        // fileURLToPath is needed for spaces and Unicode in relocated bundles.
        edits.push([
          node.getStart(tree),
          node.end,
          `__yoreFileURLToPath(${key === "dir" ? `new URL(".", ${url})` : url})${key === "dir" ? '.replace(/\\/$/, "")' : ""}`,
        ]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  for (const [start, end, value] of edits.toReversed())
    source = source.slice(0, start) + value + source.slice(end);
  if (edits.some(([, , value]) => value.includes("__yoreFileURLToPath")))
    source =
      'import { fileURLToPath as __yoreFileURLToPath } from "node:url";\n' +
      source.replace(/^#![^\n]*\n/, "");
  return source;
}

/** @param {string} repository @returns {BunPlugin} */
export function compiledResourcePaths(repository) {
  repository = realpathSync(repository);
  return {
    name: "native-resource-paths",
    setup(build) {
      build.onLoad({ filter: /\.(?:[cm]?js|tsx?)$/ }, async ({ path }) => {
        const name = relative(repository, path).split(sep).join("/");
        if (name.startsWith("../") || name.startsWith("node_modules/")) return;
        const source = await readFile(path, "utf8");
        return {
          contents: rewriteResourcePaths(source, path, name),
          loader: extname(path) === ".tsx" ? "tsx" : extname(path) === ".ts" ? "ts" : "js",
        };
      });
    },
  };
}
