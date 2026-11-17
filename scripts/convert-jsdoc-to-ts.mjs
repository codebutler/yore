#!/usr/bin/env bun
// convert-jsdoc-to-ts.mjs — the #170 mechanical JSDoc → TypeScript converter.
//
// Drives the TypeScript compiler's own `annotateWithTypeFromJSDoc` codefix
// (the "JSDoc types may be moved to TypeScript types" suggestion, diagnostic
// 80004) across a file list via the LanguageService API — the same checker
// that already validates the JSDoc under checkJs, batch-applied (what
// microsoft/ts-fix does, without the extra dependency).
//
// Contract (issue #170):
//   - Run AFTER the pure `git mv *.js *.ts` rename commit (this script edits
//     .ts files in place; it does not rename). Import-specifier rewrites are
//     a separate deterministic pass (--rewrite-specifiers) so the rename
//     commit carries them and stays content-identical per file.
//   - The tool must not invent type holes: it only MOVES types the JSDoc
//     already declares. Residue (untyped seams, driver registration) is the
//     follow-up hand pass, per the ticket.
//
// Usage:
//   bun scripts/convert-jsdoc-to-ts.mjs --rewrite-specifiers <renamed.ts...>
//       rewrites `./x.js` → `./x.ts` references TO the renamed files,
//       repo-wide (js/, sdk/, scripts/, index.html), including dynamic
//       import strings and manifest module thunks.
//   bun scripts/convert-jsdoc-to-ts.mjs --annotate <file.ts...>
//       applies the combined `annotateWithTypeFromJSDoc` codefix to each
//       file until fixed-point (an application can reveal further fixes).

import ts from "typescript-api";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, basename, dirname, resolve } from "node:path";

const args = process.argv.slice(2);
const mode = args[0];
const files = args.slice(1).map((f) => resolve(f));
if (!mode || files.length === 0) {
  console.error("usage: convert-jsdoc-to-ts.mjs --rewrite-specifiers|--annotate <files...>");
  process.exit(2);
}

if (mode === "--rewrite-specifiers") {
  // Deterministic string rewrite of references to the renamed modules.
  // Single pass: match ANY quoted specifier ending in .js, resolve it against
  // the referencing file, and rewrite the suffix only when it resolves to one
  // of the renamed files. O(files) regardless of how many targets there are.
  const renamedJs = new Set(files.map(/** @param {string} f */ (f) => f.replace(/\.ts$/, ".js")));
  const roots = ["js", "sdk", "scripts", "index.html", "sw.js", "boot.js"];
  const exts = new Set([".js", ".ts", ".mjs", ".html"]);
  const hits = [];
  const SPEC_RE = /(["'`])((?:\.{1,2}|\/js|\/sdk)[^"'`\n]*)\.js\1/g;
  /** @param {string} p */
  const walk = (p) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      if (basename(p) === "node_modules" || basename(p) === "vendor") return;
      for (const e of readdirSync(p)) walk(join(p, e));
      return;
    }
    if (![...exts].some((x) => p.endsWith(x))) return;
    const src = readFileSync(p, "utf8");
    const next = src.replace(
      SPEC_RE,
      (/** @type {string} */ m, /** @type {string} */ q, /** @type {string} */ stem) => {
        const spec = `${stem}.js`;
        let abs;
        if (spec.startsWith(".")) abs = resolve(dirname(p), spec);
        else if (spec.startsWith("/")) abs = resolve(process.cwd(), spec.slice(1));
        else return m;
        if (!renamedJs.has(abs)) return m;
        return `${q}${stem}.ts${q}`;
      },
    );
    if (next !== src) {
      writeFileSync(p, next);
      hits.push(relative(process.cwd(), p));
    }
  };
  for (const r of roots) {
    try {
      walk(resolve(r));
    } catch {}
  }
  console.log(`rewrote specifiers in ${String(hits.length)} file(s)`);
  process.exit(0);
}

if (mode !== "--annotate") {
  console.error(`unknown mode ${mode}`);
  process.exit(2);
}

// ── LanguageService host over just the target files + their import graph ──
const fileVersions = new Map(files.map((f) => [f, 0]));
const fileText = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));

const compilerOptions = {
  allowJs: true,
  checkJs: false,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ES2022,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true,
  strict: false,
  noImplicitAny: true,
};

/** @type {ts.LanguageServiceHost} */
const host = {
  getScriptFileNames: () => files,
  getScriptVersion: (f) => String(fileVersions.get(f) ?? 0),
  getScriptSnapshot: (f) => {
    const text = fileText.get(f) ?? (ts.sys.fileExists(f) ? ts.sys.readFile(f) : undefined);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => process.cwd(),
  getCompilationSettings: () => compilerOptions,
  getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  fileExists: (path) => ts.sys.fileExists(path),
  readFile: (path) => ts.sys.readFile(path),
  readDirectory: (...args) => ts.sys.readDirectory(...args),
  directoryExists: (path) => ts.sys.directoryExists(path),
  getDirectories: (path) => ts.sys.getDirectories(path),
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());

// Two compiler codefixes, applied in order:
//   1. annotateWithTypeFromJSDoc (suggestion 80004) — move declared JSDoc
//      types into syntax.
//   2. inferFromUsage (implicit-any diagnostics 7005/7006/7008/7010/7019/
//      7032/7034) — infer types for params/vars the JSDoc never covered,
//      from how they're used. Still the checker's own inference, not
//      hand-typing; residue it can't infer stays for the hand pass.
const PASSES = [
  { fixId: "annotateWithTypeFromJSDoc", source: "suggestions", codes: [80004] },
  {
    fixId: "inferFromUsage",
    source: "semantic",
    codes: [
      7005, 7006, 7008, 7010, 7019, 7032, 7034, 7043, 7044, 7045, 7046, 7047, 7048, 7049, 7050,
    ],
  },
];

for (const f of files) {
  for (const pass of PASSES) {
    let rounds = 0;
    try {
      for (;;) {
        const diags =
          pass.source === "suggestions"
            ? service.getSuggestionDiagnostics(f)
            : service.getSemanticDiagnostics(f);
        const sugg = diags.filter((d) => pass.codes.includes(d.code));
        if (sugg.length === 0) break;
        const combined = service.getCombinedCodeFix(
          { type: "file", fileName: f },
          pass.fixId,
          ts.getDefaultFormatCodeSettings("\n"),
          {},
        );
        const edits = combined.changes.filter((c) => c.fileName === f);
        if (edits.length === 0) break;
        let text = fileText.get(f);
        if (text === undefined) throw new Error(`File text is absent: ${f}`);
        // apply text changes back-to-front
        const all = edits.flatMap((c) => c.textChanges).sort((a, b) => b.span.start - a.span.start);
        for (const ch of all) {
          text =
            text.slice(0, ch.span.start) + ch.newText + text.slice(ch.span.start + ch.span.length);
        }
        fileText.set(f, text);
        const version = fileVersions.get(f);
        if (version === undefined) throw new Error(`File version is absent: ${f}`);
        fileVersions.set(f, version + 1);
        if (++rounds > 10) break; // safety
      }
    } catch (err) {
      // A codefix crash (compiler bug on one construct) must not abort the
      // whole batch — keep the file's last good text and move on; whatever
      // the fix couldn't express is hand-pass residue anyway.
      console.log(
        `${relative(process.cwd(), f)}: ${pass.fixId} CRASHED (${String((err instanceof Error && err.message) || err).slice(0, 120)})`,
      );
    }
    console.log(`${relative(process.cwd(), f)}: ${pass.fixId} (${String(rounds)} round(s))`);
  }
  const finalText = fileText.get(f);
  if (finalText === undefined) throw new Error(`File text is absent: ${f}`);
  writeFileSync(f, finalText);
}
