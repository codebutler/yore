#!/usr/bin/env bun
// App-local structural browser-host ratchet for #950.
//
// The no-lib.dom compiler catches native DOM names, but a program can evade
// that check by spelling a local interface/object with browser member names.
// That is still a DOM facade. Only the measured files below may contain those
// definitions while their vendor hosts are moved behind sdk/platform/. Counts
// can only shrink, and a clean/deleted file must be removed from the ledger.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const STRUCTURAL_MEMBERS = new Set([
  "querySelector",
  "querySelectorAll",
  "createElement",
  "createElementNS",
  "getBoundingClientRect",
  "classList",
  "adoptedStyleSheets",
  "matchMedia",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "getContext",
  "ownerDocument",
  "localStorage",
  "sessionStorage",
  "showDirectoryPicker",
]);

// Exact finding ceilings at gate introduction. Delete-only.
const STRUCTURAL_DOM_DEBT = new Map([]);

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

const propertyName = (node) => {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
    return node.text;
  }
  if (ts.isComputedPropertyName(node) && ts.isStringLiteral(node.expression)) {
    return node.expression.text;
  }
  return null;
};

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
  const record = (node, name) => {
    counts.set(rel, (counts.get(rel) ?? 0) + 1);
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const entries = findings.get(rel) ?? [];
    entries.push(`${rel}:${line + 1}:${character + 1}: defines browser-shaped \`${name}\``);
    findings.set(rel, entries);
  };
  const visit = (node) => {
    if (
      (ts.isPropertyAssignment(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node) ||
        ts.isPropertySignature(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
      STRUCTURAL_MEMBERS.has(propertyName(node.name))
    ) {
      record(node, propertyName(node.name));
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left)
    ) {
      const name = node.left.name.text;
      const hostGlobal =
        (name === "window" || name === "document") &&
        (node.left.expression.getText(source) === "self" ||
          node.left.expression.getText(source) === "globalThis");
      if (STRUCTURAL_MEMBERS.has(name) || hostGlobal) record(node, name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

let failed = false;
for (const [file, count] of counts) {
  const ceiling = STRUCTURAL_DOM_DEBT.get(file);
  if (ceiling === undefined || count > ceiling) {
    failed = true;
    console.error(
      `✗ app structural-DOM gate: ${file} has ${count} finding(s), ceiling ${ceiling ?? 0}.`,
    );
    for (const finding of findings.get(file) ?? []) console.error(`  ${finding}`);
  }
}

for (const [file] of STRUCTURAL_DOM_DEBT) {
  if ((counts.get(file) ?? 0) === 0) {
    failed = true;
    console.error(`✗ app structural-DOM gate: ${file} is clean/deleted; remove its debt entry.`);
  }
}

if (failed) process.exit(1);

const remaining = [...counts.values()].reduce((sum, count) => sum + count, 0);
console.log(
  `✓ app structural-DOM gate: ${files.length} production app files checked; ` +
    `${STRUCTURAL_DOM_DEBT.size} debt files / ${remaining} definitions remain, no new facade.`,
);
