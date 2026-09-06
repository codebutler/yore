#!/usr/bin/env bun
// Legacy element-wrapper gate.
//
// Widget now owns an HTMLElement directly. Imperative DOM owners use native
// DOM types directly, and ordinary UI composes named Widgets. The old El
// wrapper and its construction/adoption helpers must not return. The temporary
// Widget.__deprecated_el getter is intentionally not part of this list: it is
// the one approved one-way handoff from a Widget to an existing native owner.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

const LEGACY_IDENTIFIERS = new Set(["El", "ElRoot", "createEl", "wrapEl"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs"]);
const root = process.cwd();

function collectSourceFiles(directory) {
  const files = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      files.push(...collectSourceFiles(path));
    } else if (SOURCE_EXTENSIONS.has(extname(name))) {
      files.push(path);
    }
  }
  return files;
}

const files = [join(root, "js"), join(root, "sdk")].flatMap(collectSourceFiles);
const findings = [];

for (const file of files) {
  const rel = relative(root, file);
  const source = ts.createSourceFile(
    rel,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const visit = (node) => {
    if (ts.isIdentifier(node) && LEGACY_IDENTIFIERS.has(node.text)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      findings.push(`${rel}:${line + 1}:${character + 1}: legacy \`${node.text}\` identifier`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (findings.length > 0) {
  console.error("✗ legacy element-wrapper gate failed:\n");
  for (const finding of findings) console.error(`  ${finding}`);
  console.error(
    "\nUse a named Widget for UI, a native DOM type inside an existing imperative " +
      "owner, or Widget.__deprecated_el for the approved one-way handoff.",
  );
  process.exit(1);
}

console.log(
  `✓ legacy element-wrapper gate: ${files.length} js/sdk source files contain no ` +
    "El, ElRoot, createEl, or wrapEl identifiers.",
);
