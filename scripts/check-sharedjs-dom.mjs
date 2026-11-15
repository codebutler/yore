#!/usr/bin/env bun
// Shared-js DOM RATCHET (#627 / #874).
//
// This checker covers ONLY shared code under js/** EXCEPT apps/** and
// sdk/wren/runtime/** (both compiled without DOM by check-programs-nodom)
// (services, the window manager, the taskbar/desktop shell, VFS, dialogs, …).
// App DOM is covered by check-programs-nodom.mjs. Shared code had no
// DOM gate, which made #874's final-state
// rule ("no document/window left in the ported program files") an
// unenforceable promise — new shared-js DOM could be added silently, and the
// window-policy waves (#874) would ratchet against a moving target.
//
// THE RATCHET CONTRACT:
//   - SHARED_DOM_DEBT_FILES below is the measured enumeration of every shared-js
//     file that had a free DOM-global reference on the day this gate landed. It is an
//     accounting of existing debt, not an approval: nothing on the list is
//     endorsed, it is just already there.
//   - A file NOT on the list must stay DOM-free. New shared-js DOM cannot be
//     added silently — route it through sdk/platform/ (per #627's layering)
//     or, for genuinely new shell chrome, come here and justify the entry in
//     review (the bar is an architectural reason, not convenience).
//   - Entries may only ever be DELETED. When a port makes a listed file
//     DOM-free (or deletes it), this gate FAILS until its entry is removed —
//     the same commit that earns the ratchet turns it. The list never grows
//     back: that would be un-ratcheting, and review rejects it.
//
// Mechanism: parse with the TypeScript AST and flag any
// *free* reference to a DOM global (`document`, `window`, `customElements`,
// `getComputedStyle`) or an `HTML*Element` name. Free means "used as an
// expression identifier" — property KEYS, property ACCESS NAMES, and
// destructuring keys don't count, so `obj.window`, `{ document: fake }`, and
// comments can't false-positive. Type-position uses of HTML*Element DO count:
// a shared-js file that names a DOM type is part of the DOM surface being
// ratcheted down.

import ts from "typescript-api";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { PROGRAM_ROOTS } from "./program-roots.mjs";
import { join, relative } from "node:path";

const DOM_GLOBALS = new Set(["document", "window", "customElements", "getComputedStyle"]);
const HTML_ELEMENT_RE = /^HTML\w*Element$/;

// The measured shared-js DOM surface at gate-landing time, reduced by each
// completed migration. DELETE-ONLY — see the ratchet contract above.
/** @type {Set<string>} */
const SHARED_DOM_DEBT_FILES = new Set();

const root = process.cwd();
/** @type {string[]} */
const files = [];
/** @param {string} p */
const walk = (p) => {
  for (const e of readdirSync(p)) {
    const full = join(p, e);
    if (statSync(full).isDirectory()) {
      // Gated by check-programs-nodom (a real no-DOM compile), like the apps it serves.
      if (["apps", "apps", "sdk/wren/runtime"].includes(relative(root, full))) continue;
      walk(full);
    } else if (/\.(js|ts|tsx)$/.test(full) && !/\.test\.(js|ts)$/.test(full)) {
      files.push(full);
    }
  }
};
// Gated by check-programs-nodom (a real no-DOM compile), like the apps it serves.
const APP_CODE = ["apps", "sdk/wren/runtime"];
for (const r of PROGRAM_ROOTS)
  if (!APP_CODE.includes(r) && existsSync(join(root, r))) walk(join(root, r));

/** @type {string[]} */
const newDomFindings = []; // hits in files NOT on the list → new DOM, rejected
/** @type {string[]} */
const nowClean = []; // listed files with zero hits → ratchet: delete the entry
const seen = new Set();

for (const file of files) {
  const rel = relative(root, file);
  seen.add(rel);
  const src = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  /** @type {string[]} */
  const fileHits = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (DOM_GLOBALS.has(name) || HTML_ELEMENT_RE.test(name)) {
        const parent = node.parent;
        // A member NAMED like a DOM global (`static get window()`, a
        // `window` field) declares that name; it references nothing.
        const isPropertyKey =
          (ts.isPropertyAssignment(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isPropertySignature(parent) ||
            ts.isPropertyDeclaration(parent) ||
            ts.isGetAccessorDeclaration(parent) ||
            ts.isSetAccessorDeclaration(parent)) &&
          parent.name === node;
        const isAccessName = ts.isPropertyAccessExpression(parent) && parent.name === node;
        const isBindingKey = ts.isBindingElement(parent) && parent.propertyName === node;
        if (!isPropertyKey && !isAccessName && !isBindingKey) {
          const { line } = src.getLineAndCharacterOfPosition(node.getStart());
          fileHits.push(`${rel}:${String(line + 1)}: free reference to \`${name}\``);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  if (fileHits.length && !SHARED_DOM_DEBT_FILES.has(rel)) newDomFindings.push(...fileHits);
  if (!fileHits.length && SHARED_DOM_DEBT_FILES.has(rel)) nowClean.push(rel);
}

const stale = [...SHARED_DOM_DEBT_FILES].filter((f) => !seen.has(f)); // deleted/moved files

let failed = false;
if (newDomFindings.length) {
  failed = true;
  console.error("✗ sharedjs-DOM ratchet: NEW DOM use in shared js/ (#627/#874).\n");
  for (const f of newDomFindings) console.error("  " + f);
  console.error(
    `\n${String(newDomFindings.length)} DOM reference(s) outside SHARED_DOM_DEBT_FILES ` +
      "set. Shared js/ is being ratcheted DOWN to DOM-free program code — route the DOM " +
      "reach through sdk/platform/ (add a primitive if one is missing), or justify a new " +
      "SHARED_DOM_DEBT_FILES entry in review (the list is delete-only by contract; growing it is the " +
      "exception, not the workaround).",
  );
}
if (stale.length || nowClean.length) {
  failed = true;
  console.error("\n✗ sharedjs-DOM ratchet: SHARED_DOM_DEBT_FILES is stale — turn the ratchet.\n");
  for (const f of stale)
    console.error(`  ${f}: no longer exists — delete its SHARED_DOM_DEBT_FILES entry`);
  for (const f of nowClean)
    console.error(
      `  ${f}: now DOM-free — delete its SHARED_DOM_DEBT_FILES entry (entries only shrink)`,
    );
}
if (failed) process.exit(1);

console.log(
  `✓ sharedjs-DOM ratchet: ${String(files.length)} shared js/ files checked; ` +
    `${String(SHARED_DOM_DEBT_FILES.size)} enumerated DOM files remain, no new DOM outside the ledger.`,
);
