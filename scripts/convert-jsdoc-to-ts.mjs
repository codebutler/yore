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

import ts from "typescript";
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
  // Matches quoted specifiers ending in /<base>.js (or exactly ./<base>.js).
  const targets = files.map((f) => basename(f).replace(/\.ts$/, ".js"));
  const roots = ["js", "sdk", "scripts", "index.html", "sw.js"];
  const exts = new Set([".js", ".ts", ".mjs", ".html"]);
  const hits = [];
  const walk = (p) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      if (basename(p) === "node_modules" || basename(p) === "vendor") return;
      for (const e of readdirSync(p)) walk(join(p, e));
      return;
    }
    if (![...exts].some((x) => p.endsWith(x))) return;
    let src = readFileSync(p, "utf8");
    let changed = false;
    for (const t of targets) {
      // "./foo.js" | "../x/foo.js" | "/js/.../foo.js" in quotes — rewrite the
      // .js suffix only when the path segment matches the renamed basename.
      const re = new RegExp(`(["'\`])((?:[^"'\`]*/)?${t.replace(".js", "")})\\.js\\1`, "g");
      const next = src.replace(re, (m, q, stem) => {
        // Only rewrite if the referenced file IS one of the renamed ones:
        // resolve relative to the referencing file when path is relative.
        const spec = `${stem}.js`;
        let abs;
        if (spec.startsWith(".")) abs = resolve(dirname(p), spec);
        else if (spec.startsWith("/")) abs = resolve(process.cwd(), spec.slice(1));
        else return m; // bare specifier — not ours
        const renamed = files.some((f) => f.replace(/\.ts$/, ".js") === abs);
        if (!renamed) return m;
        changed = true;
        return `${q}${stem}.ts${q}`;
      });
      src = next;
    }
    if (changed) {
      writeFileSync(p, src);
      hits.push(relative(process.cwd(), p));
    }
  };
  for (const r of roots) {
    try { walk(resolve(r)); } catch {}
  }
  console.log(`rewrote specifiers in ${hits.length} file(s):\n` + hits.map((h) => "  " + h).join("\n"));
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
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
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
  { fixId: "inferFromUsage", source: "semantic", codes: [7005, 7006, 7008, 7010, 7019, 7032, 7034, 7043, 7044, 7045, 7046, 7047, 7048, 7049, 7050] },
];

for (const f of files) {
  for (const pass of PASSES) {
  let rounds = 0;
  for (;;) {
    const diags = pass.source === "suggestions"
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
    // apply text changes back-to-front
    const all = edits.flatMap((c) => c.textChanges).sort((a, b) => b.span.start - a.span.start);
    for (const ch of all) {
      text = text.slice(0, ch.span.start) + ch.newText + text.slice(ch.span.start + ch.span.length);
    }
    fileText.set(f, text);
    fileVersions.set(f, fileVersions.get(f) + 1);
    if (++rounds > 10) break; // safety
  }
  console.log(`${relative(process.cwd(), f)}: ${pass.fixId} (${rounds} round(s))`);
  }
  writeFileSync(f, fileText.get(f));
}
