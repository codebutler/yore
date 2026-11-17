#!/usr/bin/env bun
// TS import-extension gate — catch the runtime-404 footgun typecheck can't see.
//
// pc has no build step: the sw.js transpiler intercepts same-origin `.ts`/`.tsx`
// GETs and transpiles them on the fly with sucrase, which does NOT rewrite
// specifiers; the SW only intercepts those two suffixes. So a `.ts`↔`.ts` import
// that survives transpilation MUST name the literal `./foo.ts` — the browser
// fetches exactly what's written.
//
// TypeScript, meanwhile, resolves a `./foo.js` specifier to the `./foo.ts`
// SOURCE (its standard "output name" convention), so `import … from "./foo.js"`
// when only `foo.ts` exists TYPECHECKS CLEAN — then 404s at runtime because the
// browser asks the server for `/…/foo.js`, which doesn't exist. That's how #657
// shipped a `css-import.js` import in tinyemu.ts that BSOD'd the Machines app on
// main while every gate stayed green (the failing dynamic import rejected
// unhandled → the desktop's global error overlay).
//
// We can't judge this from source text alone: a TYPE-only import
// (`import type …`, or a named import sucrase determines is used only in type
// position) is ELIDED — it never fetches, so a `.js` extension on it is
// harmless. The ground truth is what the runtime actually fetches, so this gate
// transpiles each file through the SAME sucrase transform sw.js uses and then
// checks the SURVIVING relative `.js`/`.jsx` specifiers: flag any whose `.js`
// file is absent while a same-named `.ts`/`.tsx` exists.

import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { transform } from "../vendor/sucrase/sucrase.mjs";

const ROOTS = ["sdk", "shell", "apps"];
const repoRoot = new URL("..", import.meta.url).pathname;

/** @param {string} dir @param {string[]} out */
function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "vendor") continue;
      walk(p, out);
    } else if (/\.tsx?$/.test(name)) {
      out.push(p);
    }
  }
}

/** @type {string[]} */
const files = [];
for (const root of ROOTS) if (existsSync(join(repoRoot, root))) walk(join(repoRoot, root), files);

// A relative `.js`/`.jsx` specifier after `from` / `import` / `import(` —
// matched in the TRANSPILED output, so type-only imports (already elided) can't
// appear. Covers static, side-effect, dynamic imports and re-exports.
const SURVIVING_JS_RE = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.[^"']*\.jsx?)["']/g;

const problems = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  /** @type {string} */
  let out;
  try {
    /** @type {unknown} */
    const result = transform(src, {
      transforms: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
      disableESTransforms: true,
      jsxImportSource: "/js/ui",
      production: true,
    });
    if (
      typeof result !== "object" ||
      result === null ||
      !("code" in result) ||
      typeof result.code !== "string"
    )
      throw new Error("Transpiler did not return source text");
    out = result.code;
  } catch {
    // A parse failure here isn't this gate's job (tsc reports it); skip.
    continue;
  }
  for (const m of out.matchAll(SURVIVING_JS_RE)) {
    const spec = m[1];
    const abs = resolve(dirname(file), spec);
    if (existsSync(abs)) continue; // real .js/.jsx module — fine
    const tsTwin = abs.replace(/\.jsx?$/, ".ts");
    const tsxTwin = abs.replace(/\.jsx?$/, ".tsx");
    if (existsSync(tsTwin) || existsSync(tsxTwin)) {
      problems.push({
        file: file.replace(repoRoot, ""),
        spec,
        twin: (existsSync(tsTwin) ? tsTwin : tsxTwin).replace(repoRoot, ""),
      });
    }
  }
}

if (problems.length) {
  console.error(
    `✗ TS import-extension gate: ${String(problems.length)} runtime import(s) name a .js file that\n` +
      `  doesn't exist, while a .ts/.tsx twin does — these typecheck but 404 in the browser.\n`,
  );
  for (const p of problems) {
    console.error(
      `  ${p.file}\n    import "${String(p.spec)}"  →  no such .js; use the .ts twin (${p.twin})`,
    );
  }
  console.error(
    `\n  Fix: change the specifier's extension from .js to .ts (see sw.js / the no-build rule).`,
  );
  process.exit(1);
}

console.log(
  `✓ TS import-extension gate: ${String(files.length)} .ts/.tsx files — no phantom-.js runtime imports.`,
);
