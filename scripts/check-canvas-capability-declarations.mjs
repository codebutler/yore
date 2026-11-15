#!/usr/bin/env bun

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
/** @type {string[]} */
const sources = [];

/** @param {string} directory */
function walk(directory) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      walk(path);
      continue;
    }
    if (!/\.(?:js|mjs|ts|tsx)$/.test(name) || /\.test\.(?:js|mjs|ts|tsx)$/.test(name)) continue;
    sources.push(path);
  }
}

walk(join(root, "apps"));
walk(join(root, "shell"));
walk(join(root, "sdk"));
sources.push(join(root, "scripts/e2e/retained-canvas.mjs"));

/** @type {string[]} */
const failures = [];

/** @param {ts.SourceFile} source @param {ts.Node} node */
function location(source, node) {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${source.fileName}:${String(line + 1)}:${String(character + 1)}`;
}

for (const path of sources.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
  const file = relative(root, path);
  const source = ts.createSourceFile(
    file,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : file.endsWith(".mjs")
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS,
  );
  // A Canvas claims its mode lazily (sdk/gui/canvas-surface.ts), so its
  // constructor takes no profile; only the CanvasKit import rule remains.
  /** @param {ts.Node} node */
  const visit = (node) => {
    const moduleSpecifier =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length === 1
          ? node.arguments[0]
          : null;
    if (
      file.startsWith("apps/") &&
      moduleSpecifier &&
      ts.isStringLiteralLike(moduleSpecifier) &&
      /(?:^|\/)(?:canvaskit|skia-api)(?:\/|\.|$)/i.test(moduleSpecifier.text)
    )
      failures.push(`${location(source, node)}: application code cannot import CanvasKit`);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (failures.length) {
  console.error("✗ Canvas capability declaration gate:");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  "✓ Canvas capability declaration gate: no application imports CanvasKit or Skia vendor types.",
);
