/** @import { BunPlugin } from "bun" */
import ts from "typescript-api";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, posix, relative, sep } from "node:path";
import { isRelativeReference } from "./scriptc/standalone/module-urls.ts";
import { modulePath } from "./scriptc/standalone/painter-program-path.ts";

// Bundling changes import.meta.url to the bundle URL. Preserve each source
// module's resource base without baking the build machine's checkout into it.
//
// A module worker's program is the exception: an executable runs no code
// from disk, so the build compiles each program the app starts into the
// executable as an entry of its own (scriptc/standalone/module-workers.ts),
// and `workers` maps the program's repo-relative path to that entry's file
// name. The URL that names the program, `new URL("./x.ts", import.meta.url)`,
// then names the entry under the executable's module root
// (`Symbol.for("yore.packaged.modules")`, which each entry sets first), so
// whatever starts a worker with it starts the compiled program.
/** @param {string} source @param {string} filename @param {string} relativePath
 * @param {ReadonlyMap<string, string>} [workers] */ export function rewriteResourcePaths(
  source,
  filename,
  relativePath,
  workers = new Map(),
) {
  if (!source.includes("import.meta")) return source;
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  /** @type {[number,number,string][]} */
  const edits = [];
  // TypeScript sources type the global, so a build that type-checks them
  // (Bun's --compile --aot) accepts the rewritten code.
  /** @param {string} key */
  const root = (key) =>
    /\.[cm]?tsx?$/.test(filename)
      ? `(globalThis as unknown as Record<symbol, string>)[Symbol.for(${JSON.stringify(key)})]`
      : `globalThis[Symbol.for(${JSON.stringify(key)})]`;
  const url = `new URL(${JSON.stringify(relativePath)}, ${root("yore.packaged.resources")})`;
  /** The compiled entry a `new URL("<relative>", import.meta.url)` names, or
   *  undefined. @param {ts.Node} node */
  const workerEntry = (node) => {
    if (
      !ts.isNewExpression(node) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== "URL" ||
      node.arguments?.length !== 2
    )
      return undefined;
    const [path, base] = node.arguments;
    if (
      !path ||
      !base ||
      !ts.isStringLiteralLike(path) ||
      !isRelativeReference(path.text) ||
      !ts.isPropertyAccessExpression(base) ||
      !ts.isMetaProperty(base.expression) ||
      base.name.text !== "url"
    )
      return undefined;
    return workers.get(
      posix.normalize(posix.join(posix.dirname(relativePath), modulePath(path.text))),
    );
  };
  /** @param {ts.Node} node */
  function visit(node) {
    const entry = workerEntry(node);
    if (entry !== undefined) {
      edits.push([
        node.getStart(tree),
        node.end,
        `new URL(${JSON.stringify(`./${entry}`)}, ${root("yore.packaged.modules")})`,
      ]);
      return;
    }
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

/** `workers`: the module workers compiled into the executable, by
 * repo-relative program path, with their entries' file names.
 * @param {string} repository @param {ReadonlyMap<string, string>} [workers] @returns {BunPlugin} */
export function compiledResourcePaths(repository, workers = new Map()) {
  repository = realpathSync(repository);
  return {
    name: "native-resource-paths",
    setup(build) {
      build.onLoad({ filter: /\.(?:[cm]?js|tsx?)$/ }, async ({ path }) => {
        const name = relative(repository, path).split(sep).join("/");
        if (name.startsWith("../") || name.startsWith("node_modules/")) return;
        const source = await readFile(path, "utf8");
        return {
          contents: rewriteResourcePaths(source, path, name, workers),
          loader: extname(path) === ".tsx" ? "tsx" : extname(path) === ".ts" ? "ts" : "js",
        };
      });
    },
  };
}
