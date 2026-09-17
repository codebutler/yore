#!/usr/bin/env bun
// Semantic GUI code may depend on neutral contracts, shared values, and
// renderer-independent toolkit vendors. Concrete renderer/host realization
// remains below the GUI boundary and is selected by composition roots.

import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { inspectImportGraph } from "./renderer/import-graph.mjs";

const root = process.cwd();
const guiRoot = join(root, "sdk/gui");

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

function concreteRealization(path) {
  if (path.startsWith("vendor/canvaskit/") || path.startsWith("vendor/yoga/")) return true;
  if (!path.startsWith("sdk/platform/renderer/")) return false;
  const name = path.slice("sdk/platform/renderer/".length);
  return (
    /^(?:dom|skia|browser)-/.test(name) ||
    /^canvas-(?:presentation|ui-environment)\./.test(name) ||
    /^(?:app|base|shell|toolkit)-styles\./.test(name) ||
    name === "window-frame-renderer.ts"
  );
}

const entries = productionSources(guiRoot).sort();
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
  console.error("✗ GUI realization-import gate: semantic sdk/gui depends on concrete rendering:");
  for (const failure of result.failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  `✓ GUI realization-import gate: ${entries.length} production sdk/gui files avoid concrete renderer and host implementations.`,
);
