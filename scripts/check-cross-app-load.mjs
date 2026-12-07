#!/usr/bin/env bun
// Cross-app isolation gate (`docs/app-isolation.md` §2–§3, #2712).
//
// Apps interact across the boundary through generated typed clients in
// `sdk/system/scripting/clients.ts` (`tellApp`), never by calling
// `loadAppModule("<other>")` directly:
//   - `apps/<id>/scripting.ts` and `apps/<id>/wren.ts` may call
//     `loadAppModule("<id>")` for their OWN app id only.
//   - No `apps/*/manifest.ts` may declare the retired `jsMethod` field.
//   - The two live-object/callback handoffs below are delete-only exceptions
//     until they gain a capability-handle seam.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript-api";

/** Delete-only allowlist for non-serializable live-object/callback handoffs. */
const LIVE_OBJECT_EXCEPTIONS = new Set([
  "apps/terminal/terminal-window.ts", // linux.openConsole() returns a live ShellSession
  "apps/wrench/index.ts", // terminal.openWith({ command }) passes a live CommandRunner callback
]);

const listed = spawnSync("git", ["ls-files", "apps"], { encoding: "utf8" });
if (listed.error || listed.status !== 0) {
  console.error("Cross-app isolation gate file discovery failed:", listed.error || listed.stderr);
  process.exit(1);
}

/** @type {string[]} */
const violations = [];
/** @type {Set<string>} */
const seenExceptions = new Set();

for (const file of listed.stdout.split("\n")) {
  if (!/\.tsx?$/.test(file) || file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
  if (!existsSync(file)) continue;
  const appMatch = /^apps\/([^/]+)\/(.+)$/.exec(file);
  if (!appMatch) continue;
  const appId = appMatch[1];
  const relInApp = appMatch[2];
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const isSelfBridge = relInApp === "scripting.ts" || relInApp === "wren.ts";
  const isManifest = relInApp === "manifest.ts";

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (isManifest && ts.isPropertyAssignment(node)) {
      const name =
        ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null;
      if (name === "jsMethod") {
        const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
        violations.push(
          `${file}:${String(pos.line + 1)}: retired manifest field \`jsMethod\` — move verb handler to scripting.ts`,
        );
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isLoad =
        (ts.isIdentifier(callee) && callee.text === "loadAppModule") ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === "loadAppModule");
      if (isLoad) {
        const firstArg = node.arguments[0];
        const targetId =
          firstArg && (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg))
            ? firstArg.text
            : null;
        if (isSelfBridge && targetId === appId) {
          // Allowed: an app's own scripting/wren adapter loading its own instance.
        } else if (LIVE_OBJECT_EXCEPTIONS.has(file)) {
          seenExceptions.add(file);
        } else {
          const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
          violations.push(
            `${file}:${String(pos.line + 1)}: direct loadAppModule(${targetId ? JSON.stringify(targetId) : "…"}) in app code — use sdk/system/scripting/clients.ts (tellApp)`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

for (const file of LIVE_OBJECT_EXCEPTIONS) {
  if (!seenExceptions.has(file)) {
    violations.push(
      `stale exception in scripts/check-cross-app-load.mjs: ${file} no longer calls loadAppModule — remove it`,
    );
  }
}

if (violations.length) {
  console.error("✗ cross-app isolation gate failed:");
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}

console.log(
  `✓ cross-app isolation gate: apps use typed clients / tellApp (0 retired jsMethod fields, ${String(LIVE_OBJECT_EXCEPTIONS.size)} documented live-object exceptions).`,
);
