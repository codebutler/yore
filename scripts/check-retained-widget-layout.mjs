#!/usr/bin/env bun
// #950 source-layout gate: retained widget implementations are one per file,
// while retained-widgets.ts remains a compatibility barrel with no logic.

import ts from "typescript-api";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";

const root = process.cwd();
const barrelPath = join(root, "sdk/gui/retained-widgets.ts");
const widgetsPath = join(root, "sdk/gui/widgets");
const toolkitPath = join(root, "sdk/gui/toolkit.ts");
const legacyToolkitClassCeiling = 4;
const legacyToolkitConsumerCeiling = 82;
const legacyToolkitClassNames = new Set(["Widget", "Box", "Window", "SplitView"]);

function parse(path) {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TS,
  );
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
const appBarrelImports = spawnSync(
  "rg",
  ["-n", "from\\s+[\\\"'][^\\\"']*retained-widgets\\.ts[\\\"']", "js", "-g", "*.ts"],
  { cwd: root, encoding: "utf8" },
);
if (appBarrelImports.status !== 0 && appBarrelImports.status !== 1) {
  findings.push(`could not inspect application imports: ${appBarrelImports.stderr.trim()}`);
} else if (appBarrelImports.status === 0) {
  for (const match of appBarrelImports.stdout.trim().split("\n")) {
    if (match)
      findings.push(`${match}: applications must import retained names from sdk/gui/toolkit.ts`);
  }
}
const appRetainedMounts = spawnSync(
  "rg",
  ["-n", "\\.mountRetainedRoot\\(", "js", "-g", "*.ts", "-g", "!gui-app.ts"],
  { cwd: root, encoding: "utf8" },
);
if (appRetainedMounts.status !== 0 && appRetainedMounts.status !== 1) {
  findings.push(`could not inspect application composition: ${appRetainedMounts.stderr.trim()}`);
} else if (appRetainedMounts.status === 0) {
  for (const match of appRetainedMounts.stdout.trim().split("\n")) {
    if (match) findings.push(`${match}: compose semantic widgets with child(), not a mount bridge`);
  }
}
const toolkit = parse(toolkitPath);
const legacyToolkitClasses = toolkit.statements.filter(
  (statement) => ts.isClassDeclaration(statement) && isExported(statement),
).length;
if (legacyToolkitClasses !== legacyToolkitClassCeiling) {
  findings.push(
    `sdk/gui/toolkit.ts: contains ${legacyToolkitClasses} exported legacy classes; update the delete-only ceiling ${legacyToolkitClassCeiling}`,
  );
}
const tracked = spawnSync("git", ["ls-files", "-z", "js", "sdk"], {
  cwd: root,
  encoding: "utf8",
});
let legacyToolkitConsumers = 0;
if (tracked.status !== 0) {
  findings.push(`could not inspect legacy toolkit consumers: ${tracked.stderr.trim()}`);
} else {
  for (const path of tracked.stdout.split("\0").filter((entry) => /\.tsx?$/.test(entry))) {
    const absolute = join(root, path);
    if (!existsSync(absolute)) continue;
    const source = parse(absolute);
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !statement.importClause ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !statement.moduleSpecifier.text.endsWith("toolkit.ts")
      ) {
        continue;
      }
      const bindings = statement.importClause.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const specifier of bindings.elements) {
        const imported = (specifier.propertyName ?? specifier.name).text;
        if (legacyToolkitClassNames.has(imported)) legacyToolkitConsumers += 1;
      }
    }
  }
}
if (legacyToolkitConsumers !== legacyToolkitConsumerCeiling) {
  findings.push(
    `js/sdk: contain ${legacyToolkitConsumers} legacy toolkit class imports; update the delete-only ceiling ${legacyToolkitConsumerCeiling}`,
  );
}
const barrel = parse(barrelPath);
for (const statement of barrel.statements) {
  if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
    const { line, character } = barrel.getLineAndCharacterOfPosition(statement.getStart(barrel));
    findings.push(
      `sdk/gui/retained-widgets.ts:${line + 1}:${character + 1}: compatibility barrel contains an implementation`,
    );
  }
}

let widgetCount = 0;
for (const name of readdirSync(widgetsPath).filter(
  (entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"),
)) {
  const path = join(widgetsPath, name);
  const source = parse(path);
  const widgets = source.statements.filter((statement) => {
    if (!ts.isClassDeclaration(statement) || !statement.name || !isExported(statement))
      return false;
    if (statement.name.text === "RWidget") return true;
    return statement.heritageClauses?.some((clause) =>
      clause.types.some((type) => {
        const parent = type.expression;
        return ts.isIdentifier(parent) && parent.text.startsWith("R");
      }),
    );
  });
  widgetCount += widgets.length;
  if (widgets.length > 1) {
    findings.push(`sdk/gui/widgets/${name}: contains ${widgets.length} retained widget classes`);
  }
  for (const widget of widgets) {
    const expected = `${kebabCase(widget.name.text.slice(1))}.ts`;
    if (basename(path) !== expected) {
      findings.push(
        `sdk/gui/widgets/${name}: ${widget.name.text} belongs in sdk/gui/widgets/${expected}`,
      );
    }
  }
}

if (findings.length > 0) {
  console.error("✗ retained widget source-layout gate failed:\n");
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(
  `✓ retained widget source-layout gate: ${widgetCount} widgets are one per file, retained-widgets.ts is logic-free, application trees use child(), ${legacyToolkitConsumers} legacy class imports and ${legacyToolkitClasses} legacy toolkit classes remain.`,
);
