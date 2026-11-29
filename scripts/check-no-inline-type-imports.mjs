#!/usr/bin/env bun

// Keep type dependencies visible at the top of each source file. Runtime
// dynamic imports remain valid; only TypeScript/JSDoc import types are banned.

import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import ts from "typescript-api";

const ROOT = process.cwd();
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set(["node_modules", "vendor"]);

/** @param {string} directory */
async function sourceFiles(directory) {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !IGNORED_DIRECTORIES.has(entry.name))
        files.push(...(await sourceFiles(join(directory, entry.name))));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name))) {
      files.push(join(directory, entry.name));
    }
  }
  return files;
}

/** @param {string} file */
function scriptKind(file) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(?:js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** @type {string[]} */
const failures = [];
for (const file of await sourceFiles(ROOT)) {
  const source = ts.createSourceFile(
    file,
    await readFile(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file),
  );

  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isImportTypeNode(node)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      failures.push(
        `${relative(ROOT, file)}:${String(line + 1)}:${String(character + 1)}: ${node.getText(source)}`,
      );
    }
    for (const child of node.getChildren(source)) visit(child);
  }
  visit(source);
}

if (failures.length) {
  console.error(
    "Inline type imports are forbidden in maintained source; use a top-level `import type` declaration:\n",
  );
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log("No inline type imports found in maintained source.");
