#!/usr/bin/env bun
// Window-POLICY DOM gate (#874, the ratchet for the mechanics/policy split).
//
// The window layer is being split in two: mechanics move to
// `sdk/platform/renderer/dom/window.ts` (the interned `WindowHandle`), and what stays in
// `js/` — the window-manager, window-actions, the cluster, app-mount, gui-app,
// the shortcut/virtual-desktop policy — becomes DOM-FREE program code that
// composes handles.
//
// The app no-DOM gate does not cover shared policy modules. So "the policy
// half is DOM-free" would be an unverifiable
// claim on merge day and would rot within weeks — exactly the failure mode
// #723 documented, where the no-DOM gate passed vacuously for months. This
// script is the ratchet that stops that.
//
// HOW IT GROWS: Each wave adds its own files to this list IN THE SAME COMMIT
// as the port that earns them (final-state rule 3), and the list only grows:
//
//   W3  sdk/system/windows/internal/index.ts, sdk/system/windows/internal/cluster.ts,
//       sdk/system/windows/internal/{stacking,dock-layout,snap-geom}.ts
//   W4  js/window-effects/{prefs,wobbly-model}.ts
//   W5  sdk/system/windows.ts, shell/window-shortcuts.ts, sdk/system/desktops.ts
//   W6  sdk/system/windows/mount.ts, sdk/system/windows/toolkit-app.ts, sdk/system/windows/internal/{sheet,sheet-geom,
//       window-state}.ts
//
// #878 folds this into the repo-wide gate and deletes the script.
//
// The check itself is `check-toyshell-dom.mjs`'s: an AST pass failing on a free
// reference to a DOM-environment global, a DOM TYPE name used in an annotation
// or cast, or a `.raw` escape-hatch read.
import ts from "typescript-api";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

/** Policy files proven DOM-free. Append as each wave lands; never remove. */
const POLICY_FILES = [
  "sdk/system/desktops.ts",
  "shell/window-shortcuts.ts",
  "sdk/system/windows.ts",
  // #1501: window state lives on the semantic Window.
  "sdk/system/windows/internal/index.ts",
  "sdk/system/windows/internal/cluster.ts",
  "sdk/system/windows/internal/window-actions.ts",
  "sdk/system/windows/internal/window-state.ts",
  "sdk/system/windows/internal/window-policy-state.ts",
  "sdk/system/windows/internal/state.ts",
];

// A policy file may not import the DOM renderer or the browser frame glue
// either: a type-only import of the DOM WindowHandle is how policy state
// ended up stored on the browser frame (#1501, audit D1).
const FORBIDDEN_IMPORTS = [
  /(^|\/)platform\/renderer\/dom\//,
  /(^|\/)browser-window-composition\.ts$/,
];

const DOM_GLOBALS = new Set([
  "document",
  "window",
  "customElements",
  "getComputedStyle",
  "matchMedia",
  "ResizeObserver",
  "IntersectionObserver",
  "MutationObserver",
  "CSSStyleSheet",
  "DataTransfer",
  "localStorage",
  "sessionStorage",
]);

const DOM_TYPE_NAMES = new Set([
  "HTMLElement",
  "HTMLCanvasElement",
  "HTMLDivElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "PointerEvent",
  "WheelEvent",
  "MouseEvent",
  "CSSStyleSheet",
  "ShadowRoot",
  "DataTransfer",
  "EventTarget",
  "DOMTokenList",
]);

/** @param {string} specifier */
const forbiddenImport = (specifier) => FORBIDDEN_IMPORTS.some((pattern) => pattern.test(specifier));

/** @type {string[]} */
const findings = [];

for (const rel of POLICY_FILES) {
  const text = readFileSync(join(ROOT, rel), "utf8");
  const src = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
  /** @param {ts.Node} node @param {string} msg */
  const reportAt = (node, msg) => {
    const { line } = src.getLineAndCharacterOfPosition(node.getStart());
    findings.push(`${relative(ROOT, join(ROOT, rel))}:${String(line + 1)}: ${msg}`);
  };
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      forbiddenImport(node.moduleSpecifier.text)
    ) {
      reportAt(node, `imports browser frame code \`${node.moduleSpecifier.text}\``);
    }
    if (ts.isIdentifier(node)) {
      const name = node.text;
      const parent = node.parent;
      const isAccessName = ts.isPropertyAccessExpression(parent) && parent.name === node;
      const isDeclName =
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isPropertySignature(parent) ||
          ts.isPropertyDeclaration(parent) ||
          ts.isPropertyAssignment(parent) ||
          ts.isImportSpecifier(parent)) &&
        parent.name === node;
      if (
        DOM_TYPE_NAMES.has(name) &&
        (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent))
      ) {
        reportAt(node, `DOM type name \`${name}\` used as a type`);
      }
      if (DOM_GLOBALS.has(name) && !isAccessName && !isDeclName) {
        reportAt(node, `free reference to DOM global \`${name}\``);
      }
      if (isAccessName && name === "raw") {
        reportAt(node, "`.raw` escape-hatch read — compose through the handle instead");
      }
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const typeText = node.type.getText(src);
      if (DOM_TYPE_NAMES.has(typeText.replace(/\s*\|.*$/, "").trim())) {
        reportAt(node, `cast to DOM type \`${typeText}\``);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}

if (findings.length) {
  console.error("✗ window-policy-DOM gate: a ported window-policy file reaches the DOM (#874).\n");
  for (const f of findings) console.error("  " + f);
  console.error(`\n${String(findings.length)} finding(s).`);
  process.exit(1);
}
console.log(
  POLICY_FILES.length
    ? `✓ window-policy-DOM gate: ${String(POLICY_FILES.length)} window-policy file(s) are DOM-free.`
    : "✓ window-policy-DOM gate: no window-policy file ported yet (the list grows per wave).",
);
