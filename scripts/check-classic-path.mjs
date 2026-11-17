#!/usr/bin/env bun
// Phase-4 reintroduction gate for epic #420 ("one primitive — every app on
// sdk/gui, then remove all Web Components + the classic per-app path").
//
// The classic per-app UI path is GONE and must stay gone. This gate fails CI
// if any of it comes back:
//
//   1. `customElements.define(` anywhere in js/ or sdk/ — the whole point of
//      the epic is ZERO custom elements; every window/taskbar/desktop/menu/
//      dialog/table/select is now a plain element built by an sdk/gui widget
//      or a factory. (Retired across the #539/#545/#549/#553 un-wrap series.)
//   2. A per-app `apps/<id>/style.css` or `template.html` — the classic
//      "template.html + style.css loaded via loadTemplate/importCss" app shape.
//      Every app is a toolkit view now (`.claude/rules/gui-apps.md`); app CSS
//      is fluent widget calls, not a stylesheet.
//   3. `js/template-loader.ts` or any `loadTemplate(` call / template-loader
//      import — the loader that fetched those template.html files. The last
//      consumer (the network dial-up modal) was ported to widgets, so the
//      loader is deleted.
//
// The DOM CSS boundary gate owns stylesheet containment under
// sdk/platform/renderer/dom/. This gate's scope is precisely the
// classic APP path (custom elements + per-app html/css + the loader), which
// is at zero today.
//
// If you're tempted to add an exception here: don't. Build the UI as an
// sdk/gui widget instead (add the widget to the toolkit if it's missing).

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
/** @type {string[]} */
const findings = [];

// ── 1. customElements.define — zero in js/ and sdk/ ──────────────────────
const SOURCE_RE = /\.(js|mjs|ts|tsx)$/;
const DEFINE_RE = /\bcustomElements\s*\.\s*define\s*\(/;
/** @type {string[]} */
const srcFiles = [];
/** @param {string} p */
const walkSource = (p) => {
  for (const e of readdirSync(p)) {
    if (e === "node_modules") continue;
    const full = join(p, e);
    if (statSync(full).isDirectory()) walkSource(full);
    else if (SOURCE_RE.test(full)) srcFiles.push(full);
  }
};
for (const dir of ["sdk", "shell", "apps"])
  if (existsSync(join(root, dir))) walkSource(join(root, dir));

// ── 3. template-loader / loadTemplate — retired ──────────────────────────
const LOAD_TEMPLATE_RE = /\bloadTemplate\s*\(/;
const TEMPLATE_LOADER_IMPORT_RE = /from\s+["'][^"']*template-loader/;

for (const file of srcFiles) {
  const rel = relative(root, file);
  const src = readFileSync(file, "utf8");
  if (DEFINE_RE.test(src)) {
    findings.push(
      `${rel}: customElements.define(…) — the epic is ZERO custom elements; ` +
        "build the UI as an sdk/gui widget/factory (plain element) instead.",
    );
  }
  if (LOAD_TEMPLATE_RE.test(src) || TEMPLATE_LOADER_IMPORT_RE.test(src)) {
    findings.push(
      `${rel}: loadTemplate/template-loader — the classic template loader is ` +
        "retired; build the body from sdk/gui toolkit widgets.",
    );
  }
}

if (
  existsSync(join(root, "js/template-loader.ts")) ||
  existsSync(join(root, "js/template-loader.js"))
) {
  findings.push(
    "js/template-loader.*: the classic template loader is retired — do not reintroduce it.",
  );
}

// ── 2. per-app style.css / template.html — the classic app shape ─────────
const appsDir = join(root, "apps");
if (existsSync(appsDir)) {
  /** @param {string} p */
  const walkApps = (p) => {
    for (const e of readdirSync(p)) {
      if (e === "node_modules") continue;
      const full = join(p, e);
      if (statSync(full).isDirectory()) walkApps(full);
      else if (e === "style.css" || e === "template.html") {
        findings.push(
          `${relative(root, full)}: classic per-app ${e} — apps are sdk/gui ` +
            "toolkit views now (fluent styles, no template.html/style.css). See " +
            ".claude/rules/gui-apps.md.",
        );
      }
    }
  };
  walkApps(appsDir);
}

if (findings.length) {
  console.error("✗ classic-path gate: the retired classic app path must not return (#420).\n");
  for (const f of findings) console.error("  " + f);
  console.error(
    `\n${String(findings.length)} finding(s). The classic per-app path (custom elements, ` +
      "per-app template.html/style.css, the template loader) is deleted — build UI on " +
      "the sdk/gui toolkit instead (add a widget if one is missing).",
  );
  process.exit(1);
}
console.log(
  `✓ classic-path gate: ${String(srcFiles.length)} js/sdk source files — zero custom elements, ` +
    "zero per-app template.html/style.css, zero template-loader.",
);
