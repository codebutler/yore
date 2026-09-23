#!/usr/bin/env bun
// Compile every app TypeScript file without DOM libraries. This is the final
// app boundary: there is no DOM-driver allowlist or exemption ledger. The
// Wrench runtime (js/wrench-runtime/) is app code that more than one app
// runs — the Wrench IDE and every made app — so it is held to the same line.

import { spawnSync } from "node:child_process";
import { compilerFailure } from "./compiler-result.mjs";
import ts from "typescript-api";
import { existsSync, readFileSync } from "node:fs";

const APP_ROOTS = ["js/apps", "js/wrench-runtime"];

const forbiddenCanvasCasts = spawnSync(
  "rg",
  [
    "\\bas\\s+(?:OffscreenCanvasRenderingContext2D|CanvasRenderingContext2D|ImageData|ImageBitmap|CanvasPattern|CanvasGradient)",
    ...APP_ROOTS,
    "-g",
    "*.ts",
    "-g",
    "*.tsx",
  ],
  { encoding: "utf8" },
);
// CI images do not always have rg. The AST walk below is the authoritative
// scan; a missing binary must not fail the gate before that walk runs.
if (forbiddenCanvasCasts.error && forbiddenCanvasCasts.error.code !== "ENOENT") {
  console.error("No-DOM source scan failed:", forbiddenCanvasCasts.error);
  process.exit(1);
}
if (!forbiddenCanvasCasts.error && ![0, 1].includes(forbiddenCanvasCasts.status)) {
  console.error("No-DOM source scan failed:", forbiddenCanvasCasts.stderr);
  process.exit(1);
}
if (forbiddenCanvasCasts.status === 0) {
  console.error("✗ no-DOM gate: app source casts a native canvas value:");
  console.error(forbiddenCanvasCasts.stdout);
  process.exit(1);
}

// Native canvas values are permitted only inside an actual worker/platform
// implementation. A cast-only grep is insufficient: an app can still leak a
// native identifier through a type alias, parameter, protocol, or constructor.
// Walk the TypeScript AST so comments and prose do not create false positives.
const nativeCanvasNames = new Set([
  "CanvasGradient",
  "CanvasPattern",
  "CanvasRenderingContext2D",
  "ImageBitmap",
  "ImageData",
  "OffscreenCanvas",
  "OffscreenCanvasRenderingContext2D",
]);
const implementationPath = (file) =>
  file.includes("/worker/") ||
  file.endsWith("-worker.ts") ||
  file.endsWith("-worker.tsx") ||
  file.includes("/engines/boxed/boxed-worker.ts");
const listed = spawnSync("git", ["ls-files", ...APP_ROOTS], { encoding: "utf8" });
if (listed.error || listed.status !== 0) {
  console.error("No-DOM file discovery failed:", listed.error || listed.stderr);
  process.exit(1);
}
const nativeFindings = [];
if (listed.status === 0) {
  for (const file of listed.stdout.split("\n")) {
    if (!/\.tsx?$/.test(file) || file.endsWith(".test.ts") || !existsSync(file)) continue;
    if (implementationPath(file)) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.ES2022,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      if (ts.isIdentifier(node) && nativeCanvasNames.has(node.text)) {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source));
        nativeFindings.push(`${file}:${position.line + 1}:${position.character + 1}: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}
if (nativeFindings.length) {
  console.error(
    "✗ no-DOM gate: app source names a native canvas value outside worker implementation:",
  );
  for (const finding of nativeFindings) console.error(`  ${finding}`);
  process.exit(1);
}

const result = spawnSync("bun", ["--bun", "tsc", "-p", "tsconfig.nodom.json"], {
  encoding: "utf8",
});
const output = `${result.stdout || ""}${result.stderr || ""}`;
const failure = compilerFailure(result);
if (failure) {
  console.error(failure);
  process.exit(1);
}

const appErrors = output
  .split("\n")
  .filter((line) => /^js\/(apps|wrench-runtime)\/.*error TS/.test(line));

if (appErrors.length) {
  console.error("✗ no-DOM gate: app source failed the no-DOM compile.\n");
  for (const line of appErrors) console.error(`  ${line}`);
  process.exit(1);
}

console.log("✓ no-DOM gate: all app TypeScript is DOM-free.");
