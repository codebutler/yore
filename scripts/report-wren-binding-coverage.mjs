#!/usr/bin/env bun
// Informational report (not a gate): how much of the toolkit and the desktop
// services Wren can reach. Replaces the hand-kept gap table in #1091 so the
// leverage order can be re-ranked from data.
//
//   bun scripts/report-wren-binding-coverage.mjs          Markdown
//   bun scripts/report-wren-binding-coverage.mjs --json   machine-readable
//
// Checker-backed like check-public-toolkit-api.mjs: a widget is an export of
// sdk/gui/toolkit.ts whose class extends Widget (followed through re-export
// aliases), and "bound" means a Wrench control constructs it (a `new X(…)`
// in a control module that resolves to that export). Descriptor-bound
// services are listed from their descriptors. TypeScript 6's API
// (`typescript-api`); TypeScript 7 has none.

import ts from "typescript-api";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { STDLIB_SERVICES } from "../js/wren/stdlib/services.ts";
import { bindingSignatures } from "../js/wren/bindings/signatures.ts";

const root = process.cwd();
const toolkitPath = "sdk/gui/toolkit.ts";
const controlDirs = ["js/wrench-runtime/controls", "js/apps/wrench/controls"].filter((d) =>
  existsSync(join(root, d)),
);
const controlFiles = controlDirs.flatMap((d) =>
  readdirSync(join(root, d))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => join(d, f)),
);

const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram([toolkitPath, ...controlFiles], parsed.options);
const checker = program.getTypeChecker();
const toolkit = program.getSourceFile(toolkitPath);
const toolkitSymbol = toolkit && checker.getSymbolAtLocation(toolkit);
if (!toolkitSymbol) {
  console.error(`no compiler module for ${toolkitPath}`);
  process.exit(1);
}

const resolve = (symbol) =>
  symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

/** Does this class symbol extend (transitively) a class named Widget? */
function isWidget(symbol) {
  const decl = symbol.declarations?.find(ts.isClassDeclaration);
  if (!decl) return false;
  let type = checker.getDeclaredTypeOfSymbol(symbol);
  for (let depth = 0; depth < 20 && type; depth++) {
    if (type.symbol?.name === "Widget") return true;
    const bases = checker.getBaseTypes(type);
    type = bases[0];
  }
  return false;
}

// Widget exports: public name → resolved class symbol.
const widgets = new Map();
for (const exp of checker.getExportsOfModule(toolkitSymbol)) {
  const target = resolve(exp);
  if (target && target.flags & ts.SymbolFlags.Class && isWidget(target))
    widgets.set(exp.name, target);
}
const byTarget = new Map([...widgets].map(([name, sym]) => [sym, name]));

// Which controls construct which widgets.
const usedBy = new Map();
for (const file of controlFiles) {
  const source = program.getSourceFile(file);
  if (!source) continue;
  const control = file.replace(/^.*\//, "").replace(/\.ts$/, "");
  const visit = (node) => {
    if (ts.isNewExpression(node)) {
      const name = byTarget.get(resolve(checker.getSymbolAtLocation(node.expression)));
      if (name) {
        if (!usedBy.has(name)) usedBy.set(name, new Set());
        usedBy.get(name).add(control);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const hooksOf = (type) =>
  checker
    .getPropertiesOfType(type)
    .map((p) => p.name)
    .filter((n) => /^on[A-Z]/.test(n));
/** Every widget inherits Widget's own hooks (pointer, key, focus…). */
const widgetSymbol = resolve(
  checker.getExportsOfModule(toolkitSymbol).find((e) => e.name === "Widget"),
);
const baseHooks = new Set(
  widgetSymbol ? hooksOf(checker.getDeclaredTypeOfSymbol(widgetSymbol)) : [],
);

/** Event hooks (public on* members) a widget adds beyond Widget's. */
function eventHooks(symbol) {
  return hooksOf(checker.getDeclaredTypeOfSymbol(symbol)).filter((n) => !baseHooks.has(n));
}

const rows = [...widgets.keys()].sort().map((name) => ({
  widget: name,
  controls: [...(usedBy.get(name) ?? [])].sort(),
  eventHooks: eventHooks(widgets.get(name)),
}));
const bound = rows.filter((r) => r.controls.length);
const services = STDLIB_SERVICES.map((d) => ({
  name: d.name,
  members: bindingSignatures(d).length,
}));

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ widgets: rows, services }, null, 2));
} else {
  const lines = [
    "# Wren binding coverage",
    "",
    `Toolkit widgets: ${rows.length}; reachable from Wren through a Wrench control: ${bound.length}` +
      ` (${Math.round((100 * bound.length) / Math.max(1, rows.length))}%).`,
    `Descriptor-generated stdlib services: ${services.length} (${services
      .map((s) => `${s.name} ${s.members}`)
      .join(", ")} members).`,
    "",
    `Every widget also has Widget's ${baseHooks.size} input hooks; the last column lists the ones it adds.`,
    "",
    "| Widget | Wrench controls | Own on* hooks |",
    "| --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.widget} | ${r.controls.join(", ") || "—"} | ${r.eventHooks.join(", ") || "—"} |`,
    ),
    "",
  ];
  console.log(lines.join("\n"));
}
