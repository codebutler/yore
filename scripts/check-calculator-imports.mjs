#!/usr/bin/env bun
import { inspectImportGraph } from "./renderer/import-graph.mjs";

const browserModules = new Set([
  "sdk/platform/renderer/dom/dom.ts",
  "sdk/platform/events.ts",
  "sdk/platform/renderer/dom/window.ts",
  "sdk/platform/renderer/dom/theme.ts",
  "sdk/platform/fonts.ts",
  "sdk/platform/storage.ts",
  "sdk/platform/renderer/dom/window-frame-renderer.ts",
  "sdk/platform/renderer/dom/app-styles.ts",
]);
const vendorRoots = [
  "vendor/yoga/",
  "vendor/canvaskit/",
  "vendor/solid/",
  "vendor/tanstack-table/",
  // Markdown → styled runs (sdk/gui/styled-text.ts): a pure string parser
  // with no DOM or browser API, headless under bun test.
  "vendor/marked/",
  // Headless text trees and transaction mapping only. This focused bundle
  // excludes the existing CodeMirror DOM/view bundle; exercised by editing-buffer.test.ts.
  "vendor/editor-state/",
  // Pure Lezer grammars and highlighting; no CodeMirror view/language services.
  "vendor/editor-language/",
  // Existing Yjs authority for the shared editor. No y-codemirror DOM plugin.
  "vendor/yjs/",
  // css-tree: the rich-text style parser the Skia document profile shares
  // with the editing worker. A pure string parser; no DOM or browser API.
  "vendor/css-parser/",
  // parse5: the rich-text HTML codec the editing worker and the Skia port's
  // clipboard share. A pure string parser/serializer; no DOM or browser API.
  "vendor/html-parser/",
];
const trusted = /** @param {string} name @param {{typeOnly?:boolean}} dependency */ (
  name,
  dependency = {},
) =>
  vendorRoots.some((prefix) => name.startsWith(prefix)) ||
  (dependency.typeOnly === true &&
    (name.startsWith("node_modules/@tanstack/table-core/") ||
      name.startsWith("node_modules/marked/") ||
      name.startsWith("node_modules/@codemirror/state/")) &&
    /\.d\.(m|c)?ts$/.test(name));
const result = inspectImportGraph({
  root: process.cwd(),
  entries: [
    "apps/calc/view.ts",
    "sdk/platform/renderer/skia-renderer.ts",
    "scripts/renderer/single-window-policy.ts",
  ],
  forbidden: /** @param {string} name */ (name, dependency) =>
    name.startsWith("sdk/platform/renderer/dom-") ||
    name.startsWith("sdk/platform/renderer/dom/") ||
    browserModules.has(name) ||
    name.startsWith("../") ||
    ((name.startsWith("node_modules/") || name.startsWith("vendor/")) &&
      !trusted(name, dependency)),
  // Explicit reviewed vendor/declaration boundaries; runtime loaders are
  // independently exercised by the browser-free subprocess scenarios.
  trusted,
});
if (result.failures.length) {
  console.error(result.failures.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `✓ calculator import graph: ${String(result.files.length)} files, ${String(result.edges.length)} edges; no browser realization imports.`,
  );
