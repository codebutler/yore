#!/usr/bin/env bun
// B_final completeness gate for the #554 DOM-residue program.
//
// Every DOM-touching file under js/apps is now either a toolkit port or a
// DOM-typed driver in tsconfig.drivers.json — the remaining `.js` files are
// supposed to be DOM-free logic (stores, game sims, workers, protocol glue).
// This gate keeps it that way: it parses every js/apps/**/*.js with the
// TypeScript scanner and fails on any *free* reference to a DOM global
// (`document`, `window`, `customElements`, `getComputedStyle`,
// `HTML*Element`). Free means "used as an expression identifier" — property
// KEYS and property ACCESS NAMES don't count, so a Worker that synthesizes a
// fake `document` object for emscripten glue (`{ getElementById: () => … }`)
// passes without an exemption, and comments can't false-positive.
//
// The ALLOWLIST is the accounting: each entry is a documented category of
// legitimate DOM use in a `.js` file. Adding to it requires a reason —
// "I didn't want to convert the file" is not one (convert it to a driver
// via scripts/convert-jsdoc-to-ts.mjs instead).

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const DOM_GLOBALS = new Set(["document", "window", "customElements", "getComputedStyle"]);
const HTML_ELEMENT_RE = /^HTML\w*Element$/;

// path → reason. Every entry must name WHY the file legitimately touches the
// DOM while staying `.js`.
const ALLOWLIST = new Map([
  [
    "js/apps/flash/player.js",
    "classic script running INSIDE the Flash app's sandboxed player.html iframe — " +
      "not part of the app's module graph; it IS that document's own page script " +
      "(see flash/flash-window.ts).",
  ],
  [
    "js/apps/retro/player.js",
    "same shape as flash/player.js — the Retro app's in-iframe page script.",
  ],
]);

const root = process.cwd();
const files = [];
const walk = (p) => {
  for (const e of readdirSync(p)) {
    const full = join(p, e);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith(".js") && !full.endsWith(".test.js")) files.push(full);
  }
};
walk(join(root, "js/apps"));

const findings = [];
for (const file of files) {
  const rel = relative(root, file);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const fileHits = [];
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (DOM_GLOBALS.has(name) || HTML_ELEMENT_RE.test(name)) {
        const parent = node.parent;
        const isPropertyKey =
          (ts.isPropertyAssignment(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isPropertySignature(parent)) &&
          parent.name === node;
        const isAccessName = ts.isPropertyAccessExpression(parent) && parent.name === node;
        // `{ window: windowSel }` destructuring — `window` is a property
        // name there, not a global read.
        const isBindingKey = ts.isBindingElement(parent) && parent.propertyName === node;
        // `x?.document` / `obj.window` / `{ document: … }` are fine — only a
        // free-standing reference reads the real global.
        if (!isPropertyKey && !isAccessName && !isBindingKey) {
          const { line } = src.getLineAndCharacterOfPosition(node.getStart());
          fileHits.push(`${rel}:${line + 1}: free reference to \`${name}\``);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  if (fileHits.length && !ALLOWLIST.has(rel)) findings.push(...fileHits);
}

if (findings.length) {
  console.error("✗ appjs-DOM gate: js/apps *.js files must be DOM-free (#554).\n");
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${findings.length} DOM reference(s). Convert the file to a DOM-typed .ts driver ` +
      "(scripts/convert-jsdoc-to-ts.mjs + tsconfig.drivers.json) or, for a genuinely " +
      "out-of-graph page script, add a documented ALLOWLIST entry.",
  );
  process.exit(1);
}
console.log(
  `✓ appjs-DOM gate: ${files.length} js/apps .js files are DOM-free (${ALLOWLIST.size} documented exceptions).`,
);
