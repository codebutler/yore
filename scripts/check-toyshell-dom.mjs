#!/usr/bin/env bun
// js/lib/toy-shell.ts DOM-name gate (#627 Phase 3 §2).
//
// toy-shell.ts is a PROGRAM-layer file (js/lib/**) that composes
// El/platform/toolkit — it is not itself a platform module, so its own
// source must never name a lib-dom type (HTMLElement, KeyboardEvent,
// PointerEvent, Node, Element, CSSStyleSheet, …). Unlike
// scripts/check-app-nodom.mjs (which proves DOM-freedom by compiling under a
// no-dom tsc lib), a plain tsc run can't reliably catch this here: toy-shell
// legitimately holds `El`/`CanvasSurface`-typed values built from platform
// primitives whose OWN declarations reference dom-lib types, and TypeScript's
// error-recovery for an unresolved type does not re-surface at every
// downstream usage site — so a stray `HTMLElement` annotation or `as
// KeyboardEvent` cast could silently NOT produce a fresh diagnostic. This
// gate is textual/AST instead (same shape as check-appjs-dom.mjs /
// check-gui-dom.mjs): it fails on a free reference to a DOM global, a DOM
// type name used as a type annotation/assertion, or a `.raw` escape-hatch
// read. `.el` is NOT banned here — CanvasEl/El's own `.el` accessor (an El,
// never HTMLElement) is toy-shell's documented composition seam, distinct
// from a WIDGET's transitional `.el` (HTMLElement) escape hatch.
import ts from "typescript-api";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const TARGET = new URL("../js/lib/toy-shell.ts", import.meta.url).pathname;

// Deliberately NOT checked here: free `document`/`window` VALUE reads
// (proc.addListener's resize target, etc). This gate's contract is "no DOM
// TYPE names" (see the module header) — a value reach to a DOM global is a
// judgment call toy-shell.ts's own file comment makes per call site, not a
// textual ban.
const DOM_TYPE_NAMES = new Set([
  "HTMLElement",
  "HTMLCanvasElement",
  "HTMLDivElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "PointerEvent",
  "WheelEvent",
  "MouseEvent",
  "CSSStyleSheet",
  "ShadowRoot",
  "DataTransfer",
  "EventTarget",
]);

const text = readFileSync(TARGET, "utf8");
const rel = relative(ROOT, TARGET);
const src = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);

const findings = [];

function reportAt(node, msg) {
  const { line } = src.getLineAndCharacterOfPosition(node.getStart());
  findings.push(`${rel}:${line + 1}: ${msg}`);
}

function visit(node) {
  if (ts.isIdentifier(node)) {
    const name = node.text;
    const parent = node.parent;
    const isAccessName = ts.isPropertyAccessExpression(parent) && parent.name === node;
    if (
      DOM_TYPE_NAMES.has(name) &&
      (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent))
    ) {
      reportAt(node, `DOM type name \`${name}\` used as a type`);
    }
    if (isAccessName && name === "raw") {
      reportAt(node, "`.raw` escape-hatch read — compose through El's own methods instead");
    }
  }
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    const typeText = node.type.getText(src);
    if (DOM_TYPE_NAMES.has(typeText.replace(/\s*\|.*$/, "").trim())) {
      reportAt(node, `cast to DOM type \`${typeText}\``);
    }
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const callee = node.expression.text;
    if (callee === "wrapEl" || callee === "wrapUnknown") {
      reportAt(
        node,
        `\`${callee}()\` call — toy-shell hands opaque handles through, it doesn't unwrap them`,
      );
    }
  }
  ts.forEachChild(node, visit);
}
visit(src);

if (findings.length) {
  console.error(
    "✗ toyshell-DOM gate: js/lib/toy-shell.ts names a DOM type or reaches past El (#627 Phase 3 §2).\n",
  );
  for (const f of findings) console.error("  " + f);
  console.error(`\n${findings.length} finding(s).`);
  process.exit(1);
}
console.log("✓ toyshell-DOM gate: js/lib/toy-shell.ts names no DOM type.");
