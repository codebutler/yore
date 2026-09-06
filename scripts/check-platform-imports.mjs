#!/usr/bin/env bun
// Platform layering gate for #627/#950 — sdk/platform/** never imports js/**
// or runtime sdk/gui/**.
//
// The epic's architecture is three layers with one dependency direction:
// sdk/platform/ (the only code that names lib-dom types) ← sdk/gui/ (the
// widget toolkit) ← programs (js/, apps). Platform is the BOTTOM layer — it
// must be buildable/standalone with zero knowledge of the programs above it.
// An import from sdk/platform/** into js/** is a layering inversion no matter
// what it imports: a "pure leaf" app module still points the dependency arrow
// the wrong way, and a `import type` counts too — layering is about
// dependency DIRECTION, not runtime cost (the worked example: the terminal
// vendor wrappers used to import js/apps/terminal/term-{protocol,colors,
// marks}.ts + renderer-types.ts; those leaves were hoisted DOWN to
// sdk/platform/vendors/term/ and the app now imports them from there).
//
// Mechanism: parse every sdk/platform/**/*.ts with the TypeScript AST and
// collect every module specifier — static imports, `export … from`, and
// dynamic `import("…")` with a literal argument — then resolve it: relative
// specifiers against the importing file, root-relative ones ("/js/…",
// "/sdk/…") against the repo root (the served tree's root, so that is where
// they load from). Any specifier that resolves under <repo>/js/ fails. There
// is deliberately NO allowlist: the two violations that existed when this
// gate landed were fixed by the hoist above, so the invariant starts (and
// stays) absolute. If you are about to add one, hoist the shared leaf down
// into sdk/ instead — or invert it behind a platform-declared interface the
// program supplies. Remaining gap: tsconfig path aliases would not be
// resolved here — the project defines none today, so nothing escapes through
// that hole). Runtime imports into sdk/gui are also rejected; only explicit
// type-only kernel contracts are permitted there.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";

const root = process.cwd();
const platformDir = join(root, "sdk/platform");

const files = [];
const walk = (p) => {
  for (const e of readdirSync(p)) {
    const full = join(p, e);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(ts|tsx|js|mjs)$/.test(full)) files.push(full);
  }
};
walk(platformDir);

const findings = [];
for (const file of files) {
  const rel = relative(root, file);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);

  /** @param {ts.Node} node @param {string} spec */
  const check = (node, spec, kind = "runtime") => {
    // Relative specifiers resolve against the importing file; root-relative
    // ones ("/js/…", "/sdk/…") resolve against the repo root (the served
    // tree's root). Bare specifiers are node built-ins or devDeps, which
    // don't ship (tsconfig path aliases would also land here unresolved —
    // the project defines none).
    let resolved;
    if (spec.startsWith(".")) resolved = resolve(dirname(file), spec);
    else if (spec.startsWith("/")) resolved = join(root, spec);
    else return;
    const inJs = resolved === join(root, "js") || resolved.startsWith(join(root, "js") + "/");
    const inGui =
      resolved === join(root, "sdk/gui") || resolved.startsWith(join(root, "sdk/gui") + "/");
    const isKernelContract = resolved === join(root, "sdk/gui/widget-kernel.ts");
    if (inJs || (inGui && !rel.endsWith(".test.ts") && (kind === "runtime" || !isKernelContract))) {
      const { line } = src.getLineAndCharacterOfPosition(node.getStart());
      findings.push(
        `${rel}:${line + 1}: imports ${spec} (resolves into ${inJs ? "js/**" : "sdk/gui/**"})`,
      );
    }
  };

  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly =
        ts.isImportDeclaration(node) &&
        (node.importClause?.isTypeOnly === true ||
          (node.importClause?.namedBindings &&
            ts.isNamedImports(node.importClause.namedBindings) &&
            node.importClause.namedBindings.elements.length > 0 &&
            node.importClause.namedBindings.elements.every((element) => element.isTypeOnly)));
      check(node, node.moduleSpecifier.text, typeOnly ? "type" : "runtime");
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      check(node, node.arguments[0].text, "runtime");
    }
    // `import("…")` in a TYPE position (import type via typeof import(...)).
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const lit = node.argument.literal;
      if (ts.isStringLiteral(lit)) check(node, lit.text, "type");
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}

if (findings.length) {
  console.error(
    "✗ platform-imports gate: sdk/platform has upward imports into js/** or runtime sdk/gui/** (#627/#950).\n",
  );
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${findings.length} upward import(s). Platform is the bottom layer — hoist the ` +
      "shared leaf module down into sdk/ (e.g. sdk/platform/vendors/term/), or invert " +
      "the dependency behind a platform-declared interface. Type-only imports count: " +
      "layering is about dependency direction, not runtime cost.",
  );
  process.exit(1);
}
console.log(
  `✓ platform-imports gate: ${files.length} sdk/platform files have no js/** or runtime sdk/gui/** imports.`,
);
