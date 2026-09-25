#!/usr/bin/env bun
// #950 ratchet for the temporary CanvasPainter / Canvas.context escape hatch.
// Closed Canvas scene values or purpose-built renderer capabilities replace
// these exact files; the ledger and counts only shrink.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const DEBT = new Map([]);

const root = process.cwd();
const files = [];
const walk = (directory) => {
  for (const entry of readdirSync(directory)) {
    const file = join(directory, entry);
    if (statSync(file).isDirectory()) walk(file);
    else if (/\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)) files.push(file);
  }
};
walk(join(root, "js/apps"));
// The Wrench runtime is app code shared by Wrench and its made apps.
walk(join(root, "sdk", "wren", "runtime"));

const counts = new Map();
const findings = new Map();
for (const file of files) {
  const rel = relative(root, file);
  const source = ts.createSourceFile(
    rel,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const record = (node, description) => {
    counts.set(rel, (counts.get(rel) ?? 0) + 1);
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const entries = findings.get(rel) ?? [];
    entries.push(`${rel}:${line + 1}:${character + 1}: ${description}`);
    findings.set(rel, entries);
  };
  const visit = (node) => {
    if (
      ts.isIdentifier(node) &&
      (node.text === "CanvasPainter" || node.text === "createCanvasPainter")
    ) {
      record(node, `uses \`${node.text}\``);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "context" || node.expression.name.text === "ctx")
    ) {
      record(node, `calls \`.${node.expression.name.text}()\``);
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.includes("canvas-painter-contract")
    ) {
      record(node, "imports the canvas-painter contract");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

let failed = false;
for (const [file, count] of counts) {
  const ceiling = DEBT.get(file);
  if (ceiling === undefined || count > ceiling) {
    failed = true;
    console.error(
      `✗ app canvas-facade gate: ${file} has ${count} finding(s), ceiling ${ceiling ?? 0}.`,
    );
    for (const finding of findings.get(file) ?? []) console.error(`  ${finding}`);
  }
}
for (const [file] of DEBT) {
  if ((counts.get(file) ?? 0) === 0) {
    failed = true;
    console.error(`✗ app canvas-facade gate: ${file} is clean/deleted; remove its debt entry.`);
  }
}
if (failed) process.exit(1);

const remaining = [...counts.values()].reduce((sum, count) => sum + count, 0);
console.log(
  `✓ app canvas-facade gate: ${files.length} production app files checked; ` +
    `${DEBT.size} debt files / ${remaining} references remain, no new facade.`,
);
