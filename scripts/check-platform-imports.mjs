#!/usr/bin/env bun
// Platform layering gate for #627/#950 — sdk/platform/** never imports js/**
// or runtime sdk/gui/**. Explicit erased type dependencies into sdk/gui/** are
// allowed; dependencies into js/** are forbidden even when type-only.
//
// The epic's architecture is three layers with one dependency direction:
// sdk/platform/ (the only code that names lib-dom types) ← sdk/gui/ (the
// widget toolkit) ← programs (js/, apps). Platform is the BOTTOM layer — it
// must be buildable/standalone with zero knowledge of the programs above it.
// An import from sdk/platform/** into js/** is a layering inversion no matter
// what it imports: a "pure leaf" app module still points the dependency arrow
// the wrong way, and a `import type` counts too — layering is about
// dependency DIRECTION, not runtime cost (the worked example: the terminal
// vendor wrappers used to import apps/terminal/term-{protocol,colors,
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
// that hole). Runtime imports into sdk/gui are also rejected; explicit erased
// type-only imports and exports are permitted because no platform runtime
// dependency results. Literal CommonJS require and TypeScript import-equals
// forms are checked too. Computed module loads remain outside this gate: some
// platform capabilities intentionally load host-supplied resource URLs, so
// auditing those requires a separate capability contract rather than guessing
// their destination here.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Keep the CLI and fixture tests on the same path without reloading TypeScript
// in a fresh process for each import form.
/** @param {string} root @param {{log?:(message:string)=>void,error?:(message:string)=>void}} options */
export function runPlatformImportsGate(root, { log = console.log, error = console.error } = {}) {
  const platformDir = join(root, "sdk/platform");

  /** @type {string[]} */
  const files = [];
  /** @param {string} p */
  const walk = (p) => {
    for (const e of readdirSync(p)) {
      const full = join(p, e);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs)$/.test(full)) files.push(full);
    }
  };
  walk(platformDir);

  /** @type {string[]} */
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
      // Program code above the platform: the apps and the shell.
      const inJs = ["js", "apps", "shell"].some(
        (d) => resolved === join(root, d) || resolved.startsWith(join(root, d) + "/"),
      );
      const inGui =
        resolved === join(root, "sdk/gui") || resolved.startsWith(join(root, "sdk/gui") + "/");
      if (inJs || (inGui && !rel.endsWith(".test.ts") && kind === "runtime")) {
        const { line } = src.getLineAndCharacterOfPosition(node.getStart());
        findings.push(
          `${rel}:${String(line + 1)}: imports ${spec} (resolves into ${inJs ? "js/**" : "sdk/gui/**"})`,
        );
      }
    };

    /** @param {ts.Node} node */
    const visit = (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const typeOnly = ts.isImportDeclaration(node)
          ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
            (!node.importClause?.name &&
              node.importClause?.namedBindings &&
              ts.isNamedImports(node.importClause.namedBindings) &&
              node.importClause.namedBindings.elements.length > 0 &&
              node.importClause.namedBindings.elements.every((element) => element.isTypeOnly))
          : node.isTypeOnly ||
            (node.exportClause &&
              ts.isNamedExports(node.exportClause) &&
              node.exportClause.elements.length > 0 &&
              node.exportClause.elements.every((element) => element.isTypeOnly));
        check(node, node.moduleSpecifier.text, typeOnly ? "type" : "runtime");
      }
      if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression)
      ) {
        check(node, node.moduleReference.expression.text, node.isTypeOnly ? "type" : "runtime");
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        check(node, node.arguments[0].text, "runtime");
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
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
    error(
      "✗ platform-imports gate: sdk/platform has upward imports into js/** or runtime sdk/gui/** (#627/#950).\n",
    );
    for (const f of findings) error("  " + f);
    error(
      `\n${String(findings.length)} upward import(s). Platform is the bottom layer — hoist the ` +
        "shared leaf module down into sdk/ (e.g. sdk/platform/vendors/term/), or invert " +
        "the dependency behind a platform-declared interface. Explicit erased type-only " +
        "dependencies into sdk/gui are allowed; dependencies into js always fail.",
    );
    return 1;
  }
  log(
    `✓ platform-imports gate: ${String(files.length)} sdk/platform files have no js/** or runtime sdk/gui/** imports.`,
  );

  return 0;
}

// Run as a CLI (bun scripts/check-platform-imports.mjs), importable as a function from tests.
// `import.meta.main` is bun/node-24+ only; the argv comparison keeps the gate
// from silently exiting 0 on an older runtime.
/** @type {unknown} */
const mainFlag = Reflect.get(import.meta, "main");
const invocationPath = process.argv.at(1);
const invokedDirectly =
  typeof mainFlag === "boolean"
    ? mainFlag
    : invocationPath && fileURLToPath(import.meta.url) === resolve(invocationPath);
if (invokedDirectly) process.exitCode = runPlatformImportsGate(process.cwd());
