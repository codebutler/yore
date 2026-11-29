#!/usr/bin/env bun
// Semantic GUI code may depend on neutral contracts, shared values, and
// renderer-independent toolkit vendors. Concrete renderer/host realization
// remains below the GUI boundary and is selected by composition roots.

import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectImportGraph } from "./renderer/import-graph.mjs";

// Reuse the CLI implementation in-process for fixture tests.
/** @param {string} root @param {{log?:(message:string)=>void,error?:(message:string)=>void}} options */
export function runGuiRealizationImportsGate(
  root,
  { log = console.log, error = console.error } = {},
) {
  const guiRoot = join(root, "sdk/gui");

  /** @param {string} dir @returns {string[]} */
  function productionSources(dir) {
    const files = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) files.push(...productionSources(path));
      else if (/\.(?:js|mjs|ts|tsx)$/.test(name) && !/\.test\.(?:js|mjs|ts|tsx)$/.test(name))
        files.push(relative(root, path));
    }
    return files;
  }

  /** @param {string} path */ function concreteRealization(path) {
    if (path.startsWith("vendor/canvaskit/") || path.startsWith("vendor/yoga/")) return true;
    if (!path.startsWith("sdk/platform/renderer/")) return false;
    const name = path.slice("sdk/platform/renderer/".length);
    return (
      name.startsWith("dom/") ||
      /^(?:dom|skia|browser)-/.test(name) ||
      /^canvas-(?:presentation|ui-environment)\./.test(name) ||
      /^(?:app|base|shell|toolkit)-styles\./.test(name) ||
      name === "window-frame-renderer.ts"
    );
  }

  const entries = productionSources(guiRoot).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const result = inspectImportGraph({
    root,
    entries,
    traverseTypeOnly: false,
    forbidden: (path, dependency) => !dependency.typeOnly && concreteRealization(path),
    // TypeScript may resolve a runtime .mjs edge through its declaration sibling.
    // Declarations are erased; inspectImportGraph separately follows the actual
    // relative runtime file when it exists. Bare packages that resolve only to a
    // declaration do not prove their package runtime graph; this gate makes no
    // complete-package-runtime claim.
    trusted: (path) => /\.d\.(?:ts|mts|cts)$/.test(path),
  });

  if (result.failures.length) {
    error("✗ GUI realization-import gate: semantic sdk/gui depends on concrete rendering:");
    for (const failure of result.failures) error(`  ${failure}`);
    return 1;
  }

  log(
    `✓ GUI realization-import gate: ${String(entries.length)} production sdk/gui files avoid concrete renderer and host implementations.`,
  );

  return 0;
}

// Run as a CLI (bun scripts/check-gui-realization-imports.mjs), importable as a function from tests.
// `import.meta.main` is bun/node-24+ only; the argv comparison keeps the gate
// from silently exiting 0 on an older runtime.
/** @type {unknown} */
const mainFlag = Reflect.get(import.meta, "main");
const invocationPath = process.argv.at(1);
const invokedDirectly =
  typeof mainFlag === "boolean"
    ? mainFlag
    : invocationPath && fileURLToPath(import.meta.url) === resolve(invocationPath);
if (invokedDirectly) process.exitCode = runGuiRealizationImportsGate(process.cwd());
