#!/usr/bin/env bun
// Handle-provenance gate for #627 — only sdk/gui/** and sdk/platform/** may
// import `asHost`, the sole mint of the `Host` handle class.
//
// WHY THIS EXISTS AT ALL. `sdk/platform/dom.ts` declares `Host` as a class
// with a PRIVATE constructor and mints it in exactly one place, `asHost(el:
// El)` (itself just a thin call to the class's own `_mint` static). The
// private constructor buys two things on its own, and the compiler enforces
// both everywhere:
//
//   * INSPECTION is blocked — `h.el`/`h.node` (a private field) is a compile
//     error, in every tsconfig (there is no public shape to read).
//   * LITERAL FORGERY is blocked — `{}` or `{ el: someEl }` is not assignable
//     to `Host` without a cast: TypeScript typechecks classes with private
//     members nominally, so nothing but `Host`'s own methods can produce one.
//
// What neither buys is PROVENANCE. ES modules have no module-private
// exports: `asHost` is exported from the same file as `createEl`, and program
// code already imports `createEl` (every DOM driver does), so
// `asHost(createEl("div"))` type-checks from a program with no cast at all —
// a private constructor blocks `new Host(el)` directly, but `asHost` is still
// a public function like any other export. The claim "a program cannot mint
// one" was therefore FALSE as a pure type-system claim. It is true now
// because this gate makes it true. If you are reading a comment in dom.ts or
// a table row in `.claude/rules/platform-layering.md` that says a program
// cannot construct a handle, it is this script it is relying on.
//
// (A deliberate `el as unknown as Host` cast still compiles and always will —
// TypeScript has no way to forbid it. That is not this gate's job: it is banned
// by rule 1 of `.claude/rules/platform-layering.md`, enforced by review, and is
// at least loud at the call site in a way an innocent-looking `asHost(...)`
// call is not.)
//
// THE RULE. An import of `asHost` is permitted from:
//   * `sdk/platform/**` — the layer that declares `Host` and owns its class.
//   * `sdk/gui/**`      — the toolkit legitimately owns the elements it renders
//                         and is the layer that hands handles OUT (`.hostEl()`).
// Anywhere else — `js/**` (apps, DOM drivers, shared services), `scripts/`,
// anything new — fails. EXPORTING the name is narrower still: only dom.ts may do
// it, from ANY layer, since a re-export out of `sdk/gui/**` would launder the
// mint into a module a program is allowed to import (`export { asHost } from
// "…/dom.ts"`, a local `export { asHost }` over a static import, an alias in
// either direction, and `export * from "…/dom.ts"` all fail there too).
//
// If you hit this gate: you do not need to mint a handle. A widget hands you one
// through `.hostEl()`; hold it and pass it back to a platform seam. If a genuinely
// new PRODUCER of host elements exists below the program layer, it belongs in
// `sdk/`, not behind a widened allowlist here.
//
// Mechanism mirrors `scripts/check-platform-imports.mjs`: TypeScript AST over
// every `.ts`/`.tsx`/`.js`/`.mjs` under js/ and sdk/, resolving relative and
// root-relative specifiers against the importing file / the repo root. Two
// passes per file: the first records every local bound to dom.ts (static
// `import * as`, and dynamic `import("…/dom.ts")` bound by `await`, by a
// promise variable, or by a `.then(m => …)` callback) and reports the forms
// that name the mint directly; the second reports any `<that local>.asHost`.
// Concretely, all of these fail from a disallowed file:
//
//   import { asHost } from "…/dom.ts";            // static named
//   import { asHost as mint } from "…/dom.ts";    // static named, aliased
//   import * as dom from "…/dom.ts";  dom.asHost  // static namespace
//   const { asHost } = await import("…/dom.ts");  // dynamic destructured
//   (await import("…/dom.ts")).asHost             // dynamic, inline
//   const dom = await import("…/dom.ts");  dom.asHost
//   const p = import("…/dom.ts");  (await p).asHost
//   import("…/dom.ts").then((m) => m.asHost)      // callback binding
//
// and these fail from EVERY file except dom.ts, allowed layers included:
//
//   export { asHost } from "…/dom.ts";            // re-export
//   export { asHost };                            // local re-export
//   export * from "…/dom.ts";                       // wildcard
//
// WHAT IT CANNOT SEE. Detection is syntactic and per-file, so a dynamic import
// whose specifier is not a string literal (`import(someVar)`), or a module
// namespace that reaches the call site through a function boundary rather than
// a binding this file can follow (`const m = await loadDom(); m.asHost(…)`),
// is invisible to it — as is any laundering through `eval`/`Function`. Those
// forms are banned by rule 1 of `.claude/rules/platform-layering.md` and caught
// in review, exactly like the `el as unknown as Host` cast above; nothing
// mechanical stops them.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";

const root = process.cwd();
const MINT = "asHost";
const domModule = join(root, "sdk/platform/dom.ts");

/** Directories whose files may import the mint. */
const ALLOWED = ["sdk/platform", "sdk/gui"].map((p) => join(root, p));
// These browser-driving probes stand in for toolkit-owned VM hosts. Keep the
// exceptions exact so adding another script-side mint requires review.
const ALLOWED_FILES = ["scripts/e2e/qemu-clipboard.mjs", "scripts/e2e/qemu-vnet.mjs"].map((p) =>
  join(root, p),
);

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
walk(join(root, "scripts"));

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

const isAllowed = (file) =>
  ALLOWED_FILES.includes(file) || ALLOWED.some((d) => file === d || file.startsWith(d + "/"));

/** `(((x)))` → `x`. Parentheses are syntax, never semantics — never match through them. */
const unparen = (n) => (n && ts.isParenthesizedExpression(n) ? unparen(n.expression) : n);
/** The first ancestor of `n` that is not a parenthesis around it. */
const outerParent = (n) => {
  let cur = n;
  while (cur.parent && ts.isParenthesizedExpression(cur.parent)) cur = cur.parent;
  return cur.parent;
};

/** Is `node` a dynamic `import("…")` whose literal specifier resolves to dom.ts? */
const isDomImportCall = (file, node) =>
  ts.isCallExpression(node) &&
  node.expression.kind === ts.SyntaxKind.ImportKeyword &&
  node.arguments.length > 0 &&
  ts.isStringLiteralLike(node.arguments[0]) &&
  resolvesToDom(file, node.arguments[0].text);

const findings = [];
for (const file of files) {
  const rel = relative(root, file);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const allowed = isAllowed(file);
  const hits = [];

  /** Locals holding the dom.ts module NAMESPACE (`import * as dom`, `const dom = await import(…)`). */
  const domNamespaces = new Set();
  /** Locals holding the unawaited dom.ts import PROMISE (`const p = import(…)`). */
  const domPromises = new Set();

  const reportAlways = (node, msg) => {
    const { line } = src.getLineAndCharacterOfPosition(node.getStart());
    hits.push({ line: line + 1, text: `${rel}:${line + 1}: ${msg}` });
  };
  /** Importing/reaching the mint is fine inside the allowed layers; re-exporting it never is. */
  const report = (node, msg) => {
    if (!allowed) reportAlways(node, msg);
  };

  /**
   * A binding that receives the dom.ts module namespace: an identifier becomes a
   * namespace local; an object pattern is checked for the mint (incl. aliases).
   */
  const bindNamespace = (name, at) => {
    if (ts.isIdentifier(name)) {
      domNamespaces.add(name.text);
    } else if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const prop = el.propertyName ?? el.name;
        if (ts.isIdentifier(prop) && prop.text === MINT) {
          report(
            at,
            `destructures \`${MINT}\` off a dynamic import of sdk/platform/dom.ts — only sdk/gui/** and sdk/platform/** may mint a Host`,
          );
        }
      }
    }
  };

  // ---- Pass 1: record dom.ts bindings; report the forms that name the mint.
  const collect = (node) => {
    // import { asHost } from "…/dom.ts"  /  import * as dom from "…/dom.ts"
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (clause && resolvesToDom(file, spec)) {
        const b = clause.namedBindings;
        if (b && ts.isNamedImports(b)) {
          for (const el of b.elements) {
            const imported = (el.propertyName ?? el.name).text;
            if (imported === MINT) {
              report(
                node,
                `imports \`${MINT}\` from ${spec} — only sdk/gui/** and sdk/platform/** may mint a Host`,
              );
            }
          }
        } else if (b && ts.isNamespaceImport(b)) {
          domNamespaces.add(b.name.text);
        }
      }
    }

    // Re-exporting laundered the mint into a module that looks allowed — and an
    // allowed module re-exporting it locally would launder it just as well. Only
    // dom.ts may export the name, by any route: `export { asHost } from`,
    // `export { asHost }` over a static import, an alias in either direction,
    // or a wildcard `export * from "…/dom.ts"` that carries the name implicitly.
    if (ts.isExportDeclaration(node) && file !== domModule) {
      const spec =
        node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : null;
      if (!node.exportClause) {
        // export * from "…"  /  export * as ns from "…"
        if (spec && resolvesToDom(file, spec)) {
          reportAlways(
            node,
            `wildcard re-export of ${spec} carries \`${MINT}\` — the mint is exported by sdk/platform/dom.ts and nowhere else`,
          );
        }
      } else if (ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          if (local === MINT || el.name.text === MINT) {
            reportAlways(
              node,
              `exports the name \`${MINT}\`${spec ? ` from ${spec}` : ""} — the mint is exported by sdk/platform/dom.ts and nowhere else`,
            );
          }
        }
      } else if (ts.isNamespaceExport(node.exportClause) && spec && resolvesToDom(file, spec)) {
        reportAlways(
          node,
          `namespace re-export of ${spec} carries \`${MINT}\` — the mint is exported by sdk/platform/dom.ts and nowhere else`,
        );
      }
    }

    // A dynamic import of dom.ts is not itself a mint — the module object is
    // only a violation once the mint is pulled off it. So follow the binding.
    if (isDomImportCall(file, node)) {
      const up = outerParent(node);
      const awaited = up && ts.isAwaitExpression(up) ? up : null;
      const value = awaited ?? node; // the expression the binding receives
      const p = outerParent(value);

      if (ts.isVariableDeclaration(p) && unparen(p.initializer) === value) {
        // const dom = await import(…)  |  const { asHost } = await import(…)
        // const p   = import(…)        — a promise, resolved later
        if (awaited) bindNamespace(p.name, node);
        else if (ts.isIdentifier(p.name)) domPromises.add(p.name.text);
      } else if (
        ts.isBinaryExpression(p) &&
        p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        unparen(p.right) === value &&
        ts.isIdentifier(p.left)
      ) {
        // dom = await import(…)  — assignment to an already-declared local
        if (awaited) domNamespaces.add(p.left.text);
        else domPromises.add(p.left.text);
      } else if (
        awaited &&
        ts.isPropertyAccessExpression(p) &&
        unparen(p.expression) === awaited &&
        p.name.text === MINT
      ) {
        // (await import(…)).asHost — no binding at all
        report(
          p,
          `reaches \`${MINT}\` off a dynamic import of sdk/platform/dom.ts — only sdk/gui/** and sdk/platform/** may mint a Host`,
        );
      } else if (!awaited && ts.isPropertyAccessExpression(p) && p.name.text === "then") {
        // import(…).then((m) => m.asHost) — the callback param is the namespace
        const call = outerParent(p);
        if (ts.isCallExpression(call) && unparen(call.expression) === p) {
          const cb = call.arguments[0];
          if (
            cb &&
            (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) &&
            cb.parameters.length
          ) {
            bindNamespace(cb.parameters[0].name, node);
          }
        }
      }
    }

    // const { asHost } = await p  /  const dom = await p   (p a dom.ts promise)
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unparen(node.initializer);
      if (
        ts.isAwaitExpression(init) &&
        ts.isIdentifier(unparen(init.expression)) &&
        domPromises.has(unparen(init.expression).text)
      ) {
        bindNamespace(node.name, node);
      } else if (ts.isIdentifier(init) && domNamespaces.has(init.text)) {
        // const { asHost } = dom  /  const d2 = dom   — destructuring or
        // re-aliasing an ALREADY-recorded namespace binding. Without this,
        // `const dom = await import("…/dom.ts"); const { asHost } = dom;`
        // walked straight through: pass 2 only reports property ACCESS
        // (`dom.asHost`), and a bare `asHost(...)` call is an Identifier,
        // not a PropertyAccessExpression. Re-aliasing is covered too — the
        // new name joins domNamespaces, so `d2.asHost` still reports.
        bindNamespace(node.name, node);
      }
    }

    ts.forEachChild(node, collect);
  };
  collect(src);

  // ---- Pass 2: report every reach for the mint through a recorded binding.
  const check = (node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === MINT) {
      const obj = unparen(node.expression);
      if (ts.isIdentifier(obj) && domNamespaces.has(obj.text)) {
        // dom.asHost(...)
        report(
          node,
          `reaches \`${obj.text}.${MINT}\` — only sdk/gui/** and sdk/platform/** may mint a Host`,
        );
      } else if (
        ts.isAwaitExpression(obj) &&
        ts.isIdentifier(unparen(obj.expression)) &&
        domPromises.has(unparen(obj.expression).text)
      ) {
        // (await p).asHost(...)
        report(
          node,
          `reaches \`${MINT}\` off the awaited dom.ts import \`${unparen(obj.expression).text}\` — only sdk/gui/** and sdk/platform/** may mint a Host`,
        );
      }
    }
    ts.forEachChild(node, check);
  };
  check(src);

  hits.sort((a, b) => a.line - b.line);
  for (const h of hits) findings.push(h.text);
}

if (findings.length) {
  console.error(
    `✗ host-mint gate: \`${MINT}\` reached outside sdk/gui/** and sdk/platform/**, or exported outside sdk/platform/dom.ts (#627).\n`,
  );
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${findings.length} violation(s). \`${MINT}\` is the ONLY mint of the ` +
      "`Host` handle class, and handle PROVENANCE is what this gate enforces — the " +
      "private constructor itself only blocks inspection and literal forgery, not a " +
      "program calling the mint on an element it made. You almost certainly do not " +
      "need to mint one: a widget hands you a handle through `.hostEl()`; hold it and " +
      "pass it back to a platform seam. See `.claude/rules/platform-layering.md`.",
  );
  process.exit(1);
}
console.log(
  `✓ host-mint gate: ${files.length} js/ + sdk/ files; \`${MINT}\` reached only inside sdk/gui/** and sdk/platform/**, exported only by sdk/platform/dom.ts.`,
);
