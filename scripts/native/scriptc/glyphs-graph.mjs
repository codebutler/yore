// Audit the real factory, including erased imports: lazy runtime imports and
// type-only barrels both remain dependencies of scriptc's compile-time graph.
import { inspectImportGraph } from "../../renderer/import-graph.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const glyphsEntries = ["apps/glyphs/index.ts"];
const vendorRoots = [
  "vendor/editor-state/",
  "vendor/editor-language/",
  "vendor/yjs/",
  "vendor/marked/",
];
const forbiddenFiles = new Set([
  "sdk/gui/toolkit.ts",
  "sdk/system/apps.ts",
  "sdk/system/apps/internal/app-registry-types.ts",
  "sdk/system/windows/toolkit-app.ts",
  "sdk/system/windows/mount.ts",
  "sdk/platform/web-worker.ts",
]);
export function inspectGlyphsGraph(root = process.cwd(), entries = glyphsEntries) {
  /** @param {string} name @param {{typeOnly?:boolean}} [dependency] */
  const trusted = (name, dependency = {}) =>
    vendorRoots.some((prefix) => name.startsWith(prefix)) ||
    (dependency.typeOnly && /(?:^|\/)node_modules\/@codemirror\/state\/.*\.d\.ts$/.test(name));
  return inspectImportGraph({
    root,
    entries,
    trusted,
    forbidden: (name, dependency) =>
      forbiddenFiles.has(name) ||
      /^(shell\/|sdk\/wren\/|sdk\/platform\/renderer\/dom\/)/.test(name) ||
      /^sdk\/gui\/internal\/widgets\/(code-editor|rich-text-editor|web-view|mesh|engine-surface)\.ts$/.test(
        name,
      ) ||
      ((name.startsWith("../") || name.startsWith("vendor/") || name.includes("node_modules/")) &&
        !trusted(name, dependency)),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = inspectGlyphsGraph();
  if (result.failures.length) {
    console.error(result.failures.join("\n"));
    process.exitCode = 1;
  } else
    console.log(
      `Glyphs graph: ${String(result.files.length)} files, ${String(result.edges.length)} edges; no Wren, desktop bridge or browser realization.`,
    );
}
