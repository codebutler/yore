#!/usr/bin/env bun
// #950 Stage-0 retained-boundary gate.
//
// The renderer contract is a closed semantic vocabulary. GUI implementation
// code must construct widgets from semantic kinds; tag-bearing superclass
// construction is forbidden everywhere in the GUI package.

import ts from "typescript-api";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { PROGRAM_ROOTS } from "./program-roots.mjs";
import { join, relative } from "node:path";

const root = process.cwd();
const guiRoot = join(root, "sdk", "gui");
// Program code (apps, shell, sdk/{std,system,net,lib,wren}): scripts/program-roots.mjs.
const programRoots = PROGRAM_ROOTS.map((r) => join(root, r)).filter((p) => existsSync(p));
const contractPath = join(root, "sdk", "platform", "renderer", "types.ts");

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(?:js|ts|tsx)$/.test(name) && !/\.test\.(?:js|ts)$/.test(name)) out.push(path);
  }
  return out;
}

const guiFiles = sourceFiles(guiRoot);
const legacyGuiFiles = guiFiles.filter((file) => {
  const path = relative(root, file);
  return !path.startsWith("sdk/gui/internal/widgets/");
});
const programFiles = programRoots.flatMap(sourceFiles);
/** @type {Map<string,ts.SourceFile>} */
const parsed = new Map();
/** @param {string} file */
function source(file) {
  let value = parsed.get(file);
  if (!value) {
    const rel = relative(root, file);
    value = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
    parsed.set(file, value);
  }
  return value;
}

/** @param {ts.Node} node */
function propertyName(node) {
  return ts.isPropertyAccessExpression(node) ? node.name.text : null;
}

/** @param {ts.Node} node @param {Set<string>} names */
function isCallNamed(node, names) {
  if (!ts.isCallExpression(node)) return false;
  const name = propertyName(node.expression);
  return name !== null && names.has(name);
}

/** @param {ts.Node} node @returns {ts.Node | undefined} */
function parentOf(node) {
  return node.parent;
}

/** @param {ts.Node} node */
function directlyExtendsWidget(node) {
  for (let parent = parentOf(node); parent; parent = parentOf(parent)) {
    if (!ts.isClassDeclaration(parent)) continue;
    return (parent.heritageClauses ?? []).some(
      (clause) =>
        clause.token === ts.SyntaxKind.ExtendsKeyword &&
        clause.types.some(
          (type) => ts.isIdentifier(type.expression) && type.expression.text === "Widget",
        ),
    );
  }
  return false;
}

const contract = source(contractPath);
/** @type {Set<string>} */
const widgetKinds = new Set();
for (const statement of contract.statements) {
  if (!ts.isTypeAliasDeclaration(statement) || statement.name.text !== "WidgetKind") continue;
  const members = ts.isUnionTypeNode(statement.type) ? statement.type.types : [statement.type];
  for (const member of members) {
    if (ts.isLiteralTypeNode(member) && ts.isStringLiteralLike(member.literal)) {
      widgetKinds.add(member.literal.text);
    }
  }
}

const NATIVE_TYPES = new Set([
  "CSSStyleDeclaration",
  "CSSStyleSheet",
  "Document",
  "DragEvent",
  "Element",
  "Event",
  "HTMLElement",
  "IntersectionObserver",
  "KeyboardEvent",
  "MouseEvent",
  "Node",
  "PointerEvent",
  "ResizeObserver",
  "ShadowRoot",
]);

/** @type {{name:string,files:string[],hit:(node:ts.Node)=>boolean,ceilings:Record<string,number>}[]} */
const categories = [
  {
    name: "arbitrary tag-bearing Widget construction",
    files: legacyGuiFiles,
    hit: (node) =>
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.SuperKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      directlyExtendsWidget(node) &&
      !widgetKinds.has(node.arguments[0].text),
    ceilings: {},
  },
  {
    name: "attachPlatform compatibility handoff",
    files: [...guiFiles, ...programFiles],
    hit: (node) => isCallNamed(node, new Set(["attachPlatform"])),
    ceilings: {
      "shell/taskbar/quick-launch.ts": 0,
    },
  },
  {
    name: "class-shaped GUI operation",
    files: guiFiles,
    hit: (node) =>
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === "classList" || node.name.text === "cls"),
    ceilings: {},
  },
  {
    name: "selector-shaped GUI operation",
    files: guiFiles,
    hit: (node) =>
      isCallNamed(node, new Set(["querySelector", "querySelectorAll", "closest", "matches"])),
    ceilings: {},
  },
  {
    name: "attribute-shaped GUI operation",
    files: guiFiles,
    hit: (node) =>
      isCallNamed(
        node,
        new Set(["setAttribute", "getAttribute", "removeAttribute", "toggleAttribute"]),
      ),
    ceilings: {
      "sdk/gui/menu.ts": 0,
    },
  },
  {
    name: "raw style access in GUI",
    files: guiFiles,
    // `el.style.color` / `el.style =` — never a call: `Text.style("inline")`
    // is the widget's own setter, and a DOM `style` is a property, not a method.
    hit: (node) =>
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "style" &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node),
    ceilings: {
      "sdk/gui/menu.ts": 0,
    },
  },
  {
    name: "native browser type in GUI",
    files: guiFiles,
    hit: (node) => ts.isIdentifier(node) && NATIVE_TYPES.has(node.text),
    ceilings: {},
  },
  {
    name: "native listener in GUI",
    files: guiFiles,
    hit: (node) => isCallNamed(node, new Set(["addEventListener", "removeEventListener"])),
    ceilings: {},
  },
];

const failures = [];
for (const category of categories) {
  /** @type {Map<string,number>} */
  const actual = new Map();
  for (const file of category.files) {
    let count = 0;
    /** @param {ts.Node} node */
    const visit = (node) => {
      if (category.hit(node)) count++;
      ts.forEachChild(node, visit);
    };
    visit(source(file));
    if (count) actual.set(relative(root, file), count);
  }
  const expected = new Map(Object.entries(category.ceilings));
  const names = new Set([...actual.keys(), ...expected.keys()]);
  for (const file of [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const got = actual.get(file) ?? 0;
    const ceiling = expected.get(file) ?? 0;
    if (got > ceiling)
      failures.push(`${category.name}: ${file}: ${String(got)} > ceiling ${String(ceiling)}`);
    if (got < ceiling) {
      failures.push(
        `${category.name}: ${file}: ${String(got)} < ceiling ${String(ceiling)}; lower the delete-only ceiling`,
      );
    }
  }
}

/** @type {string[]} */
const contractFailures = [];
const FORBIDDEN_KEYS = new Set([
  "attribute",
  "attributes",
  "class",
  "className",
  "method",
  "selector",
  "style",
  "styleName",
  "tag",
]);
/** @param {ts.Node} node */
const visitContract = (node) => {
  if (ts.isIndexSignatureDeclaration(node)) contractFailures.push("generic index signature");
  if (ts.isIdentifier(node) && NATIVE_TYPES.has(node.text)) {
    contractFailures.push(`native type ${node.text}`);
  }
  if (
    (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node)) &&
    ts.isIdentifier(node.name) &&
    FORBIDDEN_KEYS.has(node.name.text)
  ) {
    contractFailures.push(`renderer-shaped property ${node.name.text}`);
  }
  if (
    ts.isStringLiteralLike(node) &&
    (FORBIDDEN_KEYS.has(node.text) || /^(?:attr|class|style):/.test(node.text))
  ) {
    contractFailures.push(`renderer-shaped literal ${JSON.stringify(node.text)}`);
  }
  ts.forEachChild(node, visitContract);
};
visitContract(contract);

if (contractFailures.length) {
  for (const finding of [...new Set(contractFailures)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    failures.push(`closed renderer contract: ${finding}`);
  }
}

const toolkitPath = join(guiRoot, "toolkit.ts");
for (const statement of source(toolkitPath).statements) {
  if (
    ts.isInterfaceDeclaration(statement) &&
    (statement.name.text === "WindowChrome" || statement.name.text === "KeyInfo")
  ) {
    failures.push(`renderer-neutral window contract: forbidden legacy ${statement.name.text}`);
  }
}

for (const file of guiFiles) {
  const path = relative(root, file);
  if (!path.startsWith("sdk/gui/internal/widgets/") || path.endsWith(".test.ts")) continue;
  const widgetClasses = source(file)
    .statements.filter(ts.isClassDeclaration)
    .filter((statement) =>
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
    );
  if (widgetClasses.length > 1) {
    failures.push(
      `widget modules: ${path} exports multiple widget classes (${widgetClasses
        .map((statement) => statement.name?.text)
        .join(", ")})`,
    );
  }
}

if (failures.length) {
  console.error("✗ retained-boundary gate (#950):\n");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  `✓ retained-boundary gate: closed semantic renderer contract; ${String(categories.length)} zero-invariant inventories clean.`,
);
