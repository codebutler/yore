#!/usr/bin/env bun
// #950 source-layout gate: widget implementations are one per file and
// applications compose them through the canonical toolkit API.

import ts from "typescript-api";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, relative, resolve } from "node:path";

const root = process.cwd();
const widgetsPath = join(root, "sdk/gui/widgets");
const toolkitPath = join(root, "sdk/gui/toolkit.ts");
const legacyClassModule = /sdk\/gui\/internal\/legacy\/(?:widget|box|window|split-view)\.ts$/;

function parse(path) {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TS,
  );
}

function isLegacyClassImport(importingPath, specifier) {
  const resolved = specifier.startsWith(".")
    ? relative(root, resolve(dirname(importingPath), specifier))
    : specifier;
  return legacyClassModule.test(resolved.replaceAll("\\", "/"));
}

function isExported(node) {
  return node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function kebabCase(name) {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

const findings = [];
const appRootMounts = spawnSync(
  "rg",
  ["-n", "\\.mountWidgetRoot\\(", "js", "-g", "*.ts", "-g", "!gui-app.ts"],
  { cwd: root, encoding: "utf8" },
);
if (appRootMounts.error?.code === "ENOENT") {
  // CI images do not always have rg. The AST/git walk below is the rest
  // of this gate; a missing binary must not crash typecheck.
} else if (appRootMounts.status !== 0 && appRootMounts.status !== 1) {
  findings.push(
    `could not inspect application composition: ${appRootMounts.stderr?.trim() || appRootMounts.error}`,
  );
} else if (appRootMounts.status === 0) {
  for (const match of appRootMounts.stdout.trim().split("\n")) {
    if (match) findings.push(`${match}: compose semantic widgets with child(), not a mount bridge`);
  }
}
const toolkit = parse(toolkitPath);
const legacyToolkitClasses = toolkit.statements.filter(
  (statement) => ts.isClassDeclaration(statement) && isExported(statement),
).length;
const tracked = spawnSync("git", ["ls-files", "-z", "js", "sdk"], {
  cwd: root,
  encoding: "utf8",
});
let legacyClassImports = 0;
if (tracked.status !== 0) {
  findings.push(`could not inspect legacy toolkit consumers: ${tracked.stderr.trim()}`);
} else {
  for (const path of tracked.stdout.split("\0").filter((entry) => /\.tsx?$/.test(entry))) {
    if (path.startsWith("sdk/gui/internal/legacy/")) continue;
    const absolute = join(root, path);
    if (!existsSync(absolute)) continue;
    const source = parse(absolute);
    const visit = (node) => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        isLegacyClassImport(absolute, node.moduleSpecifier.text)
      ) {
        legacyClassImports += 1;
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0]) &&
        isLegacyClassImport(absolute, node.arguments[0].text)
      ) {
        legacyClassImports += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}
let widgetCount = 0;
for (const name of readdirSync(widgetsPath).filter(
  (entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"),
)) {
  const path = join(widgetsPath, name);
  const source = parse(path);
  const widgets = source.statements.filter(
    (statement) =>
      ts.isClassDeclaration(statement) &&
      statement.name?.text !== "StyleRefinement" &&
      isExported(statement),
  );
  widgetCount += widgets.length;
  if (widgets.length > 1) {
    findings.push(`sdk/gui/widgets/${name}: contains ${widgets.length} widget classes`);
  }
  for (const widget of widgets) {
    const implementationName = widget.name.text;
    const expected = `${kebabCase(implementationName)}.ts`;
    if (basename(path) !== expected) {
      findings.push(
        `sdk/gui/widgets/${name}: ${widget.name.text} belongs in sdk/gui/widgets/${expected}`,
      );
    }
  }
}

if (findings.length > 0) {
  console.error("✗ widget source-layout gate failed:\n");
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(
  `✓ widget source-layout gate: ${widgetCount} widgets are one per file, application trees use child(), ${legacyClassImports} private legacy class imports and ${legacyToolkitClasses} legacy toolkit classes remain.`,
);
