#!/usr/bin/env bun
// Terminal boundary gate for #627 — the toolkit layer is DOM-free except at
// documented boundaries.
//
// The epic's architecture is three layers: sdk/platform/ is the ONLY code that
// names lib-dom types → sdk/gui/ (the widget toolkit) composes the platform's
// `El` node handle and never reaches the live DOM itself → programs (js/, apps)
// compose the toolkit. This gate pins the middle layer: it parses every
// sdk/gui/*.ts and fails on any *free value reference* to a DOM-environment
// global (`document`, `window`, `customElements`, `getComputedStyle`,
// `matchMedia`, the observers, `CSSStyleSheet`, `DataTransfer`, `Event`, …) that
// isn't accounted for in the ALLOWLIST below.
//
// Scope — VALUE references only. A DOM name used purely as a TYPE annotation
// (`get el(): HTMLElement`, `win: HTMLElement` in the window-manager interface,
// `(e: Event) => …`) is NOT flagged: those are the transitional `.el` typing
// surface and the js/ window-manager contract, which shrink as `.el` retires
// and are covered by the strict tsconfig, not this gate. This gate is about who
// *reaches the DOM environment at runtime*, not who *names a DOM type*.
//
// The ALLOWLIST is the accounting: each entry names a boundary file, the exact
// set of globals it may touch, and WHY. It is keyed by (file → {globals,
// reason}) rather than whole-file, so a NEW category of DOM reach in a boundary
// file (e.g. `customElements` appearing in toolkit.ts) still fails — the author
// must come here and justify it. "I didn't want to route it through El" is not a
// reason: add the primitive to sdk/platform/dom.ts and go through the handle
// (the `viewport()` seam that absorbed the popup files' `window.innerWidth`
// reads is the worked example).

import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

// The DOM-environment globals a toolkit file could reach for. Element handles
// (create/mutate/observe a node) all belong to sdk/platform's `El`; anything
// here in sdk/gui is a boundary that must be listed below.
const DOM_GLOBALS = new Set([
  "document",
  "window",
  "customElements",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
  "MutationObserver",
  "CSSStyleSheet",
  "OffscreenCanvas",
  "DataTransfer",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "ShadowRoot",
]);

// file → { globals: Set<string>, reason }. Every boundary in sdk/gui, named.
const ALLOWLIST = new Map([
  [
    "sdk/gui/table-grid.ts",
    {
      globals: new Set(["document", "window", "Node"]),
      reason:
        "the lifted @tanstack/table-core DOM-construction + interaction engine — " +
        "the ONE file in sdk/gui that builds elements with document.createElement " +
        "(every other file goes through the createEl/wrapEl platform seam), renders " +
        "cell accessors that may return a Node, and tracks column-resize drags via " +
        "window mouseup/touchend listeners.",
    },
  ],
  [
    "sdk/gui/window-surface.ts",
    {
      globals: new Set(["document", "MutationObserver", "Element", "Node", "CustomEvent"]),
      reason:
        "the window-frame boundary — bridges to the js/ window-manager (z-order, " +
        "taskbar registry, cluster-dock over sibling .yore-window elements), mounts " +
        "into #content, dispatches the geom-changed CustomEvent, and watches " +
        "document.body via a MutationObserver for disconnect. The frame's own " +
        "writes go through El; these are the WM handoff + content-host.",
    },
  ],
  [
    "sdk/gui/surface.ts",
    {
      globals: new Set(["document"]),
      reason:
        "the floating-layer host — a position:fixed mount into document.body plus " +
        "a capture-phase document pointerdown for outside-dismiss (the OS floater " +
        "convention shared by menus, popovers, dialogs).",
    },
  ],
  [
    "sdk/gui/menu.ts",
    {
      globals: new Set(["document"]),
      reason:
        "the menu engine built on Surface — capture-phase document pointerdown " +
        "listeners for outside-close of the open menu stack.",
    },
  ],
  [
    "sdk/gui/taskbar.ts",
    {
      globals: new Set(["document", "CSSStyleSheet"]),
      reason:
        "adopts the taskbar / quick-launch / start-menu constructed CSSStyleSheets " +
        "onto document.adoptedStyleSheets — the only way to adopt a sheet at the " +
        "document level (shadow roots don't inherit it).",
    },
  ],
  [
    "sdk/gui/desktop.ts",
    {
      globals: new Set(["document", "CSSStyleSheet"]),
      reason:
        "adopts the desktop-icon constructed CSSStyleSheet onto " +
        "document.adoptedStyleSheets (same document-level sheet-adoption boundary " +
        "as taskbar.ts).",
    },
  ],
  [
    "sdk/gui/style-rule.ts",
    {
      globals: new Set(["CSSStyleSheet"]),
      reason:
        "constructs the shared CSSStyleSheet that js/gui-app.ts adopts onto the " +
        "document — a leaf: the sheet is data here, adoption happens at the boundary.",
    },
  ],
  [
    "sdk/gui/card-table.ts",
    {
      globals: new Set(["requestAnimationFrame"]),
      reason:
        "the win-waterfall physics loop — an open-ended per-frame trajectory " +
        "(launch/gravity/bounce until every card rolls offscreen), which " +
        "rafTween's fixed-duration 0→1 shape can't express. Timing-only: no DOM " +
        "type is named; every element write still goes through El.",
    },
  ],
  [
    "sdk/gui/listbox.ts",
    {
      globals: new Set(["CSSStyleSheet"]),
      reason:
        "constructs the listbox-root CSSStyleSheet adopted into its floater's shadow " +
        "(the bordered-floater recipe). Viewport reads route through platform " +
        "viewport().",
    },
  ],
  [
    "sdk/gui/toolkit.ts",
    {
      globals: new Set([
        "document",
        "ShadowRoot",
        "matchMedia",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "ResizeObserver",
        "IntersectionObserver",
        "CSSStyleSheet",
      ]),
      reason:
        "the DOM-owning boundary widgets + env reads — the icon-tile micro-sheet " +
        "adoption (ShadowRoot/document instanceof), the dark-mode matchMedia query, " +
        "rAF-driven transitions, ResizeObserver/IntersectionObserver in the " +
        "DOM-owning widgets (DataTable/IconGrid/CodeEditor/Canvas/viewportHydrator), " +
        "and WebView's own-content constructed CSSStyleSheet. Ordinary widget writes " +
        "go through the Widget base's El handle.",
    },
  ],
  [
    "sdk/gui/dither.ts",
    {
      globals: new Set(["OffscreenCanvas"]),
      reason:
        "an offscreen 4×4 dither-pattern generator — pure pixel compute on an " +
        "OffscreenCanvas, never touches the live DOM tree.",
    },
  ],
]);

const root = process.cwd();
const guiDir = join(root, "sdk/gui");
const files = readdirSync(guiDir)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => join(guiDir, f));

const findings = [];
let elementConstructionOutsideEngine = [];

for (const file of files) {
  const rel = relative(root, file);
  const text = readFileSync(file, "utf8");
  const src = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
  const allowed = ALLOWLIST.get(rel);

  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (DOM_GLOBALS.has(name)) {
        const p = node.parent;
        const isKey =
          (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p)) &&
          p.name === node;
        const isAccess = ts.isPropertyAccessExpression(p) && p.name === node;
        const isBind = ts.isBindingElement(p) && p.propertyName === node;
        // Type positions (annotations, `x as Event`, `HTMLElement & {…}`) are
        // the transitional `.el` typing surface, out of scope for this gate.
        const isType = ts.isTypeReferenceNode(p) || ts.isTypeQueryNode(p);
        if (!isKey && !isAccess && !isBind && !isType) {
          if (!allowed || !allowed.globals.has(name)) {
            const { line } = src.getLineAndCharacterOfPosition(node.getStart());
            findings.push(`${rel}:${line + 1}: free reference to \`${name}\``);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  // Crown-jewel invariant: real element construction lives ONLY in the
  // table-grid engine. Everywhere else builds through createEl/wrapEl. Walk the
  // AST (not the raw text) so `document.createElement` inside a comment or a
  // string doesn't false-positive.
  const construction = (node) => {
    if (
      rel !== "sdk/gui/table-grid.ts" &&
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "document" &&
      node.name.text === "createElement"
    ) {
      const { line } = src.getLineAndCharacterOfPosition(node.getStart());
      elementConstructionOutsideEngine.push(`${rel}:${line + 1}: document.createElement`);
    }
    ts.forEachChild(node, construction);
  };

  visit(src);
  construction(src);
}

let failed = false;
if (findings.length) {
  failed = true;
  console.error(
    "✗ gui-DOM gate: sdk/gui touches a DOM global outside its documented boundary (#627).\n",
  );
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${findings.length} reference(s). Route it through the sdk/platform/dom.ts El ` +
      "handle (add a primitive if one is missing — see viewport()), or, if it is a " +
      "genuine boundary, add/extend the ALLOWLIST entry in this file with a reason.",
  );
}
if (elementConstructionOutsideEngine.length) {
  failed = true;
  console.error(
    "\n✗ gui-DOM gate: document.createElement outside the table-grid engine — build " +
      "elements through createEl()/named toolkit widgets, not raw:\n",
  );
  for (const e of elementConstructionOutsideEngine) console.error("  " + e);
}
if (failed) process.exit(1);

console.log(
  `✓ gui-DOM gate: ${files.length} sdk/gui files are DOM-free outside ` +
    `${ALLOWLIST.size} documented boundaries; element construction confined to table-grid.ts.`,
);
