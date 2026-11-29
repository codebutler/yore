#!/usr/bin/env bun
// Widget-name gate for the Wren/Wrench runtime.
//
// The runtime keeps no per-widget or per-tray-kind code: what a widget or a
// tray kind can do is DECLARED on it (`@wren-*` tags on the TypeScript class,
// `#tray…` attributes on the Wren library class) and the runtime reads the
// declarations (.claude/rules/wren.md, .claude/rules/wrench-apps.md). This
// gate keeps a name from coming back as a branch, a table or a bridge in
// sdk/wren/runtime, sdk/wren/gen, sdk/wren/bindings and apps/wrench.
//
// The names are not a list kept here: they are every designer control
// (`DESIGNER_CONTROLS`, sdk/wren/generated/designer) and every tray kind,
// tray class and `#items` class (sdk/wren/generated/tray), so a new widget or
// kind is covered the moment it is generated.
//
// What it flags (TypeScript AST, so comments are never code):
// - a name's string literal used to DECIDE or LOOK UP: compared (`===`,
//   `!==`, `==`, `!=`), a `case`, an `in` test, an element of an array or a
//   Set/Map literal, an index (`x["Repeater"]`), an object key, a
//   `.has/.get/.set/.add/.delete/.includes/.indexOf/.startsWith/.endsWith/
//   .localeCompare("X")` argument, or a literal type (`kind: "Store" | …`);
// - a name's string literal HELD for later use: a variable's initializer
//   (`const T = "DataTable"`), an enum member's value, or a parameter's
//   default (`(t = "Canvas")`), so a constant cannot carry a name past the
//   comparisons above;
// - an unquoted object key or `instanceof` naming one (not a class imported
//   from vendor/: Yjs's `Y.Text` is not the Text widget);
// - an identifier `Wrench<Name>…_` (a per-widget bridge class);
// - inside string and template text (the Wren the runtime emits): Wren's
//   `is <Name>`, `== "<Name>"` / `!= "<Name>"`, and `Wrench<Name>…_`;
// - one widget's OWN member read by name off a control: `x.props.direction`,
//   `x.binds?.rowsSelectable`, `props["flow"]`, or a row key compared with
//   one (`key === "gridRowSizes"`, `row.key !== "rowsSelectable"`).
//   The member names are every designer row key that is not a member of the
//   generated `Widget` class (what every control has: `font`, `gap`,
//   `enabled`): a key only some widgets have is a capability, so the class
//   declares which member plays the part and the runtime reads the declaration.
//
// What it does NOT flag, on purpose: a name as a property VALUE or a call
// ARGUMENT (`label: "Text"`, `type: "TextArea"` in a template's seed data,
// `cls("Signal", …)`, `row("Icon", …)`). Those are data and display text, and
// flagging them would bury the gate in markers. The blind spots this leaves:
// a table built of objects keyed by a property value
// (`[{ widget: "Repeater", … }]`), registration calls
// (`register("Repeater", …)`), a name assembled at run time
// (`"Re" + "peater"`), and a member read through a getter taking its name
// (`instance.get("rowsSelectable")`: `.get` is every Map's too). Review those
// shapes by eye.
//
// A use that is not per-widget handling — the reactive core's own class
// names, a reserved Wren global — carries `// wren-name-ok: <why>` on its
// line or the line above. A marker needs a reason and must cover a hit (a
// stale marker fails). There is no ledger; *.test.ts files are skipped.
// Wired into `bun run typecheck`.
import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
export const SCAN_ROOTS = ["sdk/wren/runtime", "sdk/wren/gen", "sdk/wren/bindings", "apps/wrench"];
const RULE = ".claude/rules/wren.md § The runtime keeps no per-widget code";
const MARKER = /wren-name-ok:(.*)$/;
const MEMBERSHIP = new Set([
  "has",
  "get",
  "set",
  "add",
  "delete",
  "includes",
  "indexOf",
  "startsWith",
  "endsWith",
  "localeCompare",
]);
const COMPARE = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * Every designer control's and tray kind's name, from the generated catalogs.
 * @returns {Promise<Set<string>>}
 */
export async function runtimeNames() {
  const { DESIGNER_CONTROLS } = await import("../sdk/wren/generated/designer/index.ts");
  const { WREN_TRAY_KINDS, WREN_ITEM_SOURCES } =
    await import("../sdk/wren/generated/tray/index.ts");
  /** @type {Set<string>} */
  const names = new Set([
    ...DESIGNER_CONTROLS.map((c) => c.widget),
    ...WREN_TRAY_KINDS.flatMap((k) => [k.kind, k.className]),
    ...WREN_ITEM_SOURCES.map((s) => s.className),
  ]);
  // A vacuous pass is a broken gate: the catalogs must name what they always have.
  for (const known of ["Repeater", "Canvas", "Timer", "Store", "Signal", "Query"])
    if (!names.has(known))
      throw new Error(`widget-name gate: the generated catalogs no longer name ${known}`);
  return names;
}

/**
 * The designer row keys that are one widget's own members: every row key of a
 * generated control that the base `Widget` class does not have.
 * @returns {Promise<Set<string>>}
 */
export async function memberNames() {
  const { DESIGNER_CONTROLS } = await import("../sdk/wren/generated/designer/index.ts");
  const { Widget: WidgetDesc } = await import("../sdk/wren/generated/gui/toolkit/Widget.ts");
  const base = new Set([...Object.keys(WidgetDesc.props), ...Object.keys(WidgetDesc.methods)]);
  /** @type {Set<string>} */
  const keys = new Set();
  for (const c of DESIGNER_CONTROLS) for (const r of c.rows) if (!base.has(r.key)) keys.add(r.key);
  for (const known of ["direction", "rowsSelectable", "flow"])
    if (!keys.has(known))
      throw new Error(
        `widget-name gate: the generated catalogs no longer name the member ${known}`,
      );
  return keys;
}

/** @param {ts.Expression} expr @returns {boolean} a control's `props`/`binds` record */
function isRecordOfRows(expr) {
  const name = ts.isPropertyAccessExpression(expr)
    ? expr.name.text
    : ts.isIdentifier(expr)
      ? expr.text
      : null;
  return name === "props" || name === "binds";
}

/** @param {ts.Expression} expr @returns {boolean} a designer row's key (`key`, `row.key`) */
function isRowKey(expr) {
  return ts.isIdentifier(expr)
    ? expr.text === "key"
    : ts.isPropertyAccessExpression(expr) && expr.name.text === "key";
}

/**
 * What the string literal `node` is doing, when that is deciding or looking up.
 * @param {ts.StringLiteral | ts.NoSubstitutionTemplateLiteral} node
 * @returns {string | null}
 */
function literalRole(node) {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent)) {
    if (COMPARE.has(parent.operatorToken.kind)) return "compared";
    if (parent.operatorToken.kind === ts.SyntaxKind.InKeyword && parent.left === node)
      return "an `in` test";
  }
  if (ts.isCaseClause(parent) && parent.expression === node) return "a `case`";
  if (ts.isArrayLiteralExpression(parent)) return "a list/Set/Map element";
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return "an index";
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node)
    return "an object key";
  if (ts.isComputedPropertyName(parent)) return "an object key";
  if (ts.isLiteralTypeNode(parent)) return "a literal type";
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return "a held constant";
  if (ts.isEnumMember(parent) && parent.initializer === node) return "an enum value";
  if (ts.isParameter(parent) && parent.initializer === node) return "a parameter default";
  if (
    ts.isCallExpression(parent) &&
    parent.arguments.includes(node) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    MEMBERSHIP.has(parent.expression.name.text)
  )
    return `a .${parent.expression.name.text}() argument`;
  return null;
}

/**
 * Wren text inside a TS string: `is X`, `== "X"`, `"X" ==`, `WrenchX…_`.
 * @param {Set<string>} names
 * @returns {{ re: RegExp; what: string }[]}
 */
function wrenPatterns(names) {
  const alt = [...names].sort((a, b) => b.length - a.length).join("|");
  const q = `\\\\?"`;
  return [
    { re: new RegExp(`\\bis\\s+(${alt})\\b(?![\\w(.])`, "g"), what: "a Wren `is` test" },
    { re: new RegExp(`[=!]=\\s*${q}(${alt})${q}`, "g"), what: "a Wren comparison" },
    { re: new RegExp(`${q}(${alt})${q}\\s*[=!]=`, "g"), what: "a Wren comparison" },
    { re: new RegExp(`\\bWrench(${alt})\\w*_`, "g"), what: "a per-widget Wrench bridge" },
  ];
}

/**
 * The widget-name hits in one TypeScript source: `{ line, message }` per hit
 * (1-based), after `wren-name-ok` markers; a marker with no reason, or one
 * covering no hit, is itself a hit.
 * @param {string} source
 * @param {Set<string>} names
 * @param {string} [fileName]
 * @param {Set<string>} [members] one widget's own member names (`memberNames`)
 * @returns {{ line: number; message: string }[]}
 */
export function findWidgetNames(source, names, fileName = "x.ts", members = new Set()) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true);
  const bridge = new RegExp(`^Wrench(${[...names].join("|")})\\w*_$`);
  const wren = wrenPatterns(names);
  // A class imported from vendor/ (Yjs's Y.Text) is not a Yore widget.
  /** @type {Set<string>} */
  const vendorLocals = new Set();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    if (!statement.moduleSpecifier.text.includes("/vendor/")) continue;
    const clause = statement.importClause;
    if (clause?.name) vendorLocals.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) vendorLocals.add(bindings.name.text);
    else if (bindings) for (const e of bindings.elements) vendorLocals.add(e.name.text);
  }
  /** @param {ts.Expression} expr @returns {ts.Expression} */
  const rootOf = (expr) => (ts.isPropertyAccessExpression(expr) ? rootOf(expr.expression) : expr);
  /** @type {Map<number, string>} */
  const raw = new Map();
  /** @param {number} pos */
  const lineAt = (pos) => file.getLineAndCharacterOfPosition(pos).line + 1;
  /** @param {number} line @param {string} message */
  const add = (line, message) => {
    if (!raw.has(line)) raw.set(line, message);
  };
  /** @param {ts.Node} node @param {string} text @param {number} offset */
  const scanText = (node, text, offset) => {
    // Wren line comments inside the emitted source are not code either.
    const code = text
      .split("\n")
      .map((l) => l.replace(/(^|\s)\/\/.*$/, "$1"))
      .join("\n");
    for (const { re, what } of wren)
      for (const m of code.matchAll(re)) {
        const before = code.slice(0, m.index).split("\n").length - 1;
        add(lineAt(node.getStart(file) + offset) + before, `${what} names ${String(m[1])}`);
      }
  };
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (names.has(node.text)) {
        const role = literalRole(node);
        if (role) add(lineAt(node.getStart(file)), `"${node.text}" as ${role}`);
      }
      const parent = node.parent;
      if (members.has(node.text)) {
        if (
          ts.isElementAccessExpression(parent) &&
          parent.argumentExpression === node &&
          isRecordOfRows(parent.expression)
        )
          add(lineAt(node.getStart(file)), `the member ${node.text} read by name`);
        else if (
          ts.isBinaryExpression(parent) &&
          COMPARE.has(parent.operatorToken.kind) &&
          isRowKey(parent.left === node ? parent.right : parent.left)
        )
          add(lineAt(node.getStart(file)), `the member "${node.text}" compared with a row key`);
      }
      scanText(node, node.text, 1);
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      scanText(node, node.text, 1);
    } else if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (
        members.has(node.text) &&
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        isRecordOfRows(parent.expression)
      )
        add(lineAt(node.getStart(file)), `the member ${node.text} read by name`);
      else if (bridge.test(node.text)) add(lineAt(node.getStart(file)), `bridge ${node.text}`);
      else if (
        names.has(node.text) &&
        (ts.isPropertyAssignment(parent) ||
          ts.isShorthandPropertyAssignment(parent) ||
          ts.isMethodDeclaration(parent) ||
          ts.isPropertySignature(parent)) &&
        parent.name === node &&
        ts.isObjectLiteralExpression(parent.parent)
      )
        add(lineAt(node.getStart(file)), `${node.text} as an object key`);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    ) {
      const right = ts.isPropertyAccessExpression(node.right) ? node.right.name : node.right;
      const root = rootOf(node.right);
      const vendor = ts.isIdentifier(root) && vendorLocals.has(root.text);
      if (ts.isIdentifier(right) && names.has(right.text) && !vendor)
        add(lineAt(node.getStart(file)), `instanceof ${right.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  // Markers: `// wren-name-ok: <why>` on the hit's line or the line above.
  const lines = source.split("\n");
  /** @type {{ line: number; message: string }[]} */
  const hits = [];
  /** @type {Set<number>} */
  const used = new Set();
  for (const [line, message] of raw) {
    const marker = [line, line - 1].find((l) => MARKER.test(lines[l - 1] ?? ""));
    if (marker === undefined)
      hits.push({ line, message: `${message}: declare the capability instead (${RULE})` });
    else used.add(marker);
  }
  lines.forEach((text, i) => {
    const match = MARKER.exec(text);
    if (!match) return;
    if (match[1].trim().length < 8)
      hits.push({ line: i + 1, message: "a wren-name-ok marker needs its reason" });
    else if (!used.has(i + 1))
      hits.push({ line: i + 1, message: "a wren-name-ok marker that covers no widget name" });
  });
  return hits.sort((a, b) => a.line - b.line);
}

/**
 * Whether the gate reads a file of this name: source, never a test.
 * @param {string} name
 */
export function isScanned(name) {
  return /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.[cm]?[jt]sx?$/.test(name);
}

/** @param {string} dir @returns {string[]} */
function sources(dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (isScanned(name)) out.push(path);
  }
  return out;
}

if (import.meta.main) {
  const names = await runtimeNames();
  const members = await memberNames();
  const offenders = [];
  for (const root of SCAN_ROOTS) {
    const files = sources(join(ROOT, root));
    if (!files.length) throw new Error(`widget-name gate: ${root} has no sources to scan`);
    for (const file of files)
      for (const hit of findWidgetNames(readFileSync(file, "utf8"), names, file, members))
        offenders.push(`${relative(ROOT, file)}:${String(hit.line)}: ${hit.message}`);
  }
  if (offenders.length) {
    console.error("✗ widget-name gate: the Wren runtime names a widget or tray kind:");
    for (const offender of offenders) console.error("  " + offender);
    process.exit(1);
  }
  console.log(
    `✓ widget-name gate: no runtime branch names any of ${String(names.size)} widgets/kinds or ${String(members.size)} widget members.`,
  );
}
