#!/usr/bin/env bun
// One-time AST migration of toolkit Glyph consumers to the consolidated Icon.
import ts from "typescript-api";
/** @import {Node} from "typescript-api" */
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const files = execFileSync(
  "rg",
  [
    "-l",
    "\\bGlyph\\b|\\bGlyphSpec\\b|\\bGlyphComposite\\b|\\bGlyphIcon\\b",
    "apps",
    "sdk",
    "shell",
    "scripts",
    "--glob",
    "*.ts",
    "--glob",
    "*.mjs",
  ],
  { encoding: "utf8" },
)
  .trim()
  .split("\n");
const names = new Map([
  ["Glyph", "Icon"],
  ["GlyphSpec", "IconSpec"],
  ["GlyphComposite", "IconComposite"],
  ["GlyphIcon", "IconName"],
  ["GlyphMetrics", "IconMetrics"],
  ["GlyphOptions", "IconOptions"],
]);

for (const file of files) {
  if (file.startsWith("sdk/wren/generated/")) continue;
  const source = readFileSync(file, "utf8");
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = ast.statements.filter(ts.isImportDeclaration);
  /** @type {Set<string>} */
  const migratedImports = new Set();
  for (const decl of imports) {
    if (!ts.isStringLiteral(decl.moduleSpecifier)) continue;
    const from = decl.moduleSpecifier.text;
    if (
      !from.endsWith("/glyph.ts") &&
      from !== "./glyph.ts" &&
      !/\/pictures\.ts$|\/toolkit\.ts$/.test(from)
    )
      continue;
    const bindings = decl.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const item of bindings.elements)
        if (names.has(item.name.text)) migratedImports.add(item.name.text);
  }
  const dynamicGlyph =
    file.startsWith("shell/") && source.includes("sdk/gui/toolkit.ts") && source.includes(".Glyph");
  const migrates = migratedImports.size > 0 || dynamicGlyph;
  if (!migrates) continue;
  /** @type {Array<[number,number,string]>} */
  const edits = [];
  /** @param {Node} node */
  function visit(node) {
    if (
      ts.isIdentifier(node) &&
      (migratedImports.has(node.text) || (dynamicGlyph && node.text === "Glyph"))
    ) {
      const replacement = names.get(node.text);
      if (replacement === undefined) throw new Error(`No replacement for ${node.text}`);
      edits.push([node.getStart(ast), node.getEnd(), replacement]);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const decl of imports) {
    if (
      ts.isStringLiteral(decl.moduleSpecifier) &&
      (decl.moduleSpecifier.text.endsWith("/glyph.ts") ||
        decl.moduleSpecifier.text === "./glyph.ts")
    )
      edits.push([
        decl.moduleSpecifier.getStart(ast),
        decl.moduleSpecifier.getEnd(),
        JSON.stringify(decl.moduleSpecifier.text.replace(/glyph\.ts$/, "icon.ts")),
      ]);
  }
  let migrated = source;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    migrated = migrated.slice(0, start) + replacement + migrated.slice(end);
  if (migrated !== source) writeFileSync(file, migrated);
}
