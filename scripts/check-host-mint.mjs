#!/usr/bin/env bun
// Handle-provenance gate for #627 — only sdk/gui/** and sdk/platform/** may
// import `asHostEl`, the sole mint of the branded `HostEl` handle.
//
// WHY THIS EXISTS AT ALL. `sdk/platform/dom.ts` declares `HostEl` as a branded
// nominal type and mints it in exactly one place, `asHostEl(el: El)`. The brand
// buys two things on its own, and the compiler enforces both everywhere:
//
//   * INSPECTION is blocked — `h.tagName` is a compile error, in every tsconfig.
//   * LITERAL FORGERY is blocked — `{ [BRAND]: true }` cannot be written, because
//     the brand symbol is `declare`d and never defined, so no program can name it.
//
// What the brand does NOT buy is PROVENANCE. ES modules have no module-private
// exports: `asHostEl` is exported from the same file as `createEl`, and program
// code already imports `createEl` (every DOM driver does), so
// `asHostEl(createEl("div"))` type-checks from a program with no cast at all.
// The claim "a program cannot mint one" was therefore FALSE as a pure type-system
// claim. It is true now because this gate makes it true. If you are reading a
// comment in dom.ts or a table row in `.claude/rules/platform-layering.md` that
// says a program cannot construct a handle, it is this script it is relying on.
//
// (A deliberate `el as unknown as HostEl` cast still compiles and always will —
// TypeScript has no way to forbid it. That is not this gate's job: it is banned
// by rule 1 of `.claude/rules/platform-layering.md`, enforced by review, and is
// at least loud at the call site in a way an innocent-looking `asHostEl(...)`
// call is not.)
//
// THE RULE. An import of `asHostEl` is permitted from:
//   * `sdk/platform/**` — the layer that declares the brand and owns both casts.
//   * `sdk/gui/**`      — the toolkit legitimately owns the elements it renders
//                         and is the layer that hands handles OUT (`.hostEl()`).
// Anywhere else — `js/**` (apps, DOM drivers, shared services), `scripts/`,
// anything new — fails. Re-exporting the name from outside `sdk/platform/dom.ts`
// also fails, since that would launder the mint into an allowed-looking module.
//
// If you hit this gate: you do not need to mint a handle. A widget hands you one
// through `.hostEl()`; hold it and pass it back to a platform seam. If a genuinely
// new PRODUCER of host elements exists below the program layer, it belongs in
// `sdk/`, not behind a widened allowlist here.
//
// Mechanism mirrors `scripts/check-platform-imports.mjs`: TypeScript AST over
// every `.ts`/`.tsx`/`.js`/`.mjs` under js/ and sdk/, resolving relative and
// root-relative specifiers against the importing file / the repo root. Static
// imports, `export … from`, and dynamic `import("…")` with a literal argument
// are all covered; a namespace import of dom.ts is flagged only if it actually
// reaches `.asHostEl`.

import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";

const root = process.cwd();
const MINT = "asHostEl";
const domModule = join(root, "sdk/platform/dom.ts");

/** Directories whose files may import the mint. */
const ALLOWED = ["sdk/platform", "sdk/gui"].map((p) => join(root, p));

const files = [];
const walk = (p) => {
  for (const e of readdirSync(p)) {
    if (e === "node_modules") continue;
    const full = join(p, e);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(ts|tsx|js|mjs)$/.test(full)) files.push(full);
  }
};
walk(join(root, "js"));
walk(join(root, "sdk"));

/** Does `spec`, imported from `file`, resolve to sdk/platform/dom.ts? */
function resolvesToDom(file, spec) {
  let base;
  if (spec.startsWith(".")) base = resolve(dirname(file), spec);
  else if (spec.startsWith("/")) base = join(root, spec);
  else return false;
  // The tree imports with explicit extensions (.ts) per the project's rule, but
  // accept the extensionless form too so a future specifier style can't slip by.
  return base === domModule || base === domModule.replace(/\.ts$/, "");
}

const isAllowed = (file) => ALLOWED.some((d) => file === d || file.startsWith(d + "/"));

const findings = [];
for (const file of files) {
  const rel = relative(root, file);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const allowed = isAllowed(file);

  /** Namespace-import locals bound to dom.ts (`import * as dom from "…/dom.ts"`). */
  const domNamespaces = new Set();

  const report = (node, msg) => {
    const { line } = src.getLineAndCharacterOfPosition(node.getStart());
    findings.push(`${rel}:${line + 1}: ${msg}`);
  };

  const visit = (node) => {
    // import { asHostEl } from "…/dom.ts"  /  import * as dom from "…/dom.ts"
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (clause && resolvesToDom(file, spec)) {
        const b = clause.namedBindings;
        if (b && ts.isNamedImports(b)) {
          for (const el of b.elements) {
            const imported = (el.propertyName ?? el.name).text;
            if (imported === MINT && !allowed) {
              report(node, `imports \`${MINT}\` from ${spec} — only sdk/gui/** and sdk/platform/** may mint a HostEl`);
            }
          }
        } else if (b && ts.isNamespaceImport(b)) {
          domNamespaces.add(b.name.text);
        }
      }
    }

    // export { asHostEl } from "…/dom.ts" — re-exporting laundered the mint
    // into a module that looks allowed. Only dom.ts itself may export the name.
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (resolvesToDom(file, spec) && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const imported = (el.propertyName ?? el.name).text;
          if (imported === MINT && file !== domModule) {
            report(node, `re-exports \`${MINT}\` from ${spec} — the mint is exported by sdk/platform/dom.ts and nowhere else`);
          }
        }
      }
    }

    // const { asHostEl } = await import("…/dom.ts")
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      resolvesToDom(file, node.arguments[0].text) &&
      !allowed
    ) {
      // A dynamic import of dom.ts is only a violation if the mint is actually
      // pulled off it; the whole module object is not itself a mint.
      const text = node.parent?.parent?.getText?.() ?? "";
      if (new RegExp(`\\b${MINT}\\b`).test(text)) {
        report(node, `dynamically imports \`${MINT}\` from ${node.arguments[0].text}`);
      }
    }

    // dom.asHostEl(...) through a namespace import.
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      domNamespaces.has(node.expression.text) &&
      node.name.text === MINT &&
      !allowed
    ) {
      report(node, `reaches \`${node.expression.text}.${MINT}\` — only sdk/gui/** and sdk/platform/** may mint a HostEl`);
    }

    ts.forEachChild(node, visit);
  };
  visit(src);
}

if (findings.length) {
  console.error(`✗ host-mint gate: \`${MINT}\` imported outside sdk/gui/** and sdk/platform/** (#627).\n`);
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${findings.length} violation(s). \`${MINT}\` is the ONLY mint of the branded ` +
      "`HostEl` handle, and handle PROVENANCE is what this gate enforces — the brand " +
      "itself only blocks inspection and literal forgery, not a program calling the " +
      "mint on an element it made. You almost certainly do not need to mint one: a " +
      "widget hands you a handle through `.hostEl()`; hold it and pass it back to a " +
      "platform seam. See `.claude/rules/platform-layering.md`.",
  );
  process.exit(1);
}
console.log(
  `✓ host-mint gate: ${files.length} js/ + sdk/ files; \`${MINT}\` imported only inside sdk/gui/** and sdk/platform/**.`,
);
