#!/usr/bin/env bun
// App semantic-boundary gate for #950.
//
// Production app modules must depend on semantic toolkit/window APIs, never
// on the aggregate platform DOM adapter or native window-policy internals.
// Tests are excluded because they may exercise those boundaries directly.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const root = process.cwd();
const appsDir = resolve(root, "apps");
const forbiddenModules = new Set([
  resolve(root, "sdk", "platform", "renderer", "dom", "dom.ts"),
  resolve(root, "sdk", "platform", "renderer", "dom", "window.ts"),
  resolve(root, "sdk", "system", "windows", "internal", "window-el.ts"),
  resolve(root, "shell", "browser-window-composition.ts"),
]);
/** @type {string[]} */
const files = [];

/** @param {string} directory @returns {void} */
function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const file = resolve(directory, entry);
    if (statSync(file).isDirectory()) walk(file);
    else if (/\.(ts|tsx|js|mjs)$/.test(file) && !/\.test\.[jt]sx?$/.test(file)) files.push(file);
  }
}
walk(appsDir);
// The Wrench runtime is app code shared by Wrench and its made apps.
walk(resolve(root, "sdk", "wren", "runtime"));

/** @type {string[]} */
const findings = [];
for (const file of files) {
  const rel = relative(root, file);
  const source = ts.createSourceFile(
    rel,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  /** @param {ts.Node} node @param {string} specifier */
  const check = (node, specifier) => {
    if (!specifier.startsWith(".")) return;
    const resolved = resolve(dirname(file), specifier);
    const target = forbiddenModules.has(resolved)
      ? resolved
      : forbiddenModules.has(`${resolved}.ts`)
        ? `${resolved}.ts`
        : null;
    if (!target) return;
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push(
      `${rel}:${String(line + 1)}:${String(character + 1)}: imports ${specifier} (${relative(root, target)})`,
    );
  };

  /** @param {ts.Node} node @returns {void} */
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      check(node, node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      check(node.arguments[0], node.arguments[0].text);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const literal = node.argument.literal;
      if (ts.isStringLiteral(literal)) check(node, literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (findings.length > 0) {
  console.error(
    "✗ app semantic-boundary gate: production apps imports a forbidden native window/platform seam:",
  );
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(
  `✓ app semantic-boundary gate: ${String(files.length)} production app files use focused seams.`,
);
