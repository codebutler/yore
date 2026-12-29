#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { ICON_ASSETS } from "../sdk/platform/renderer/icon-assets.ts";
// Static icon contract gate. Every literal icon requested by app/toolkit code
// must be realized by the renderer's finite .px-* map, and every mapped local
// asset must exist. Dynamic names still resolve through the same audited maps
// (app manifests and icon-bearing data objects are included below).

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript-api";
import { PROGRAM_ROOTS } from "./program-roots.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
// Program code (scripts/program-roots.mjs) and the toolkit.
const SOURCE_ROOTS = [...PROGRAM_ROOTS.map((r) => join(ROOT, r)), join(ROOT, "sdk", "gui")].filter(
  (d) => existsSync(d),
);
const ICON_PROPERTY_NAMES = new Set([
  "glyph",
  "icon",
  "iconName",
  "labelIcon",
  "trailingIcon",
  "trailingIconName",
]);

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
  }
  return files;
}

/** @param {string} value */
function iconName(value) {
  if (!/^(?:px-)?[a-z0-9][a-z0-9-]*$/.test(value)) return null;
  return value.replace(/^px-/, "");
}

/** @param {ts.Expression | undefined} expression @returns {string[]} */
function literalStrings(expression) {
  if (!expression) return [];
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (ts.isConditionalExpression(expression)) {
    return [...literalStrings(expression.whenTrue), ...literalStrings(expression.whenFalse)];
  }
  if (
    ts.isBinaryExpression(expression) &&
    (expression.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    return [...literalStrings(expression.left), ...literalStrings(expression.right)];
  }
  if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)) {
    return literalStrings(expression.expression.expression);
  }
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    return literalStrings(expression.expression);
  }
  return [];
}

/** Whether a property is one of a message box's options, whose icon is the kind of
 *  its message ("question") and no glyph's name.
 * @param {ts.Node} property */
function ofMessageBox(property) {
  const call = property.parent.parent;
  return (
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === "messageDialog"
  );
}

const mappings = new Map(Object.entries(ICON_ASSETS).map(([name, path]) => [name, `../${path}`]));

/** @type {Map<string, Set<string>>} */
const requested = new Map();
for (const file of SOURCE_ROOTS.flatMap(sourceFiles)) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  /** @param {string} value @param {ts.Node} node */
  const record = (value, node) => {
    const name = iconName(value);
    if (!name) return;
    const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
    const location = `${relative(ROOT, file)}:${String(pos.line + 1)}`;
    const locations = requested.get(name) ?? new Set();
    locations.add(location);
    requested.set(name, locations);
  };
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Icon"
    ) {
      for (const value of literalStrings(node.arguments?.[0])) record(value, node);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "appFolderIcon"
    ) {
      for (const value of literalStrings(node.arguments[0])) record(value, node);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "icon" || node.expression.name.text === "name")
    ) {
      for (const value of literalStrings(node.arguments[0])) record(value, node);
    }
    if (ts.isPropertyAssignment(node)) {
      const property =
        ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : "";
      if (ICON_PROPERTY_NAMES.has(property) && !ofMessageBox(node)) {
        for (const value of literalStrings(node.initializer)) record(value, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const failures = [];
for (const [name, locations] of [...requested].sort(([a], [b]) => a.localeCompare(b))) {
  if (!mappings.has(name)) failures.push(`missing .px-${name}: ${[...locations].join(", ")}`);
}
for (const [name, url] of [...mappings].sort(([a], [b]) => a.localeCompare(b))) {
  if (!url.startsWith("../img/")) continue;
  const asset = join(ROOT, url.slice(3));
  if (!existsSync(asset)) failures.push(`.px-${name} maps to missing ${relative(ROOT, asset)}`);
}

if (failures.length) {
  console.error("✗ icon contract gate:");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

execFileSync(
  process.execPath,
  [join(ROOT, "scripts", "renderer", "build-blueprint-filters.mjs"), "--check"],
  { stdio: "inherit" },
);

console.log(
  `✓ icon contract gate: ${String(requested.size)} literal names resolve through ${String(mappings.size)} mapped assets.`,
);
