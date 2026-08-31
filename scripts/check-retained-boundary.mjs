#!/usr/bin/env bun
// #950 Stage-0 retained-boundary gate.
//
// The renderer contract is a closed semantic vocabulary. Existing GUI-native
// implementation debt is frozen behind exact, delete-only per-file ceilings:
// a new file or added occurrence fails, and removing an occurrence also fails
// until its ceiling is lowered in the same reviewed change.

import ts from "typescript-api";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const guiRoot = join(root, "sdk", "gui");
const jsRoot = join(root, "js");
const contractPath = join(root, "sdk", "platform", "renderer", "types.ts");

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
  return !path.startsWith("sdk/gui/retained-") && !path.startsWith("sdk/gui/widgets/");
});
const programFiles = sourceFiles(jsRoot);
const parsed = new Map();
function source(file) {
  let value = parsed.get(file);
  if (!value) {
    const rel = relative(root, file);
    value = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
    parsed.set(file, value);
  }
  return value;
}

function propertyName(node) {
  return ts.isPropertyAccessExpression(node) ? node.name.text : null;
}

function isCallNamed(node, names) {
  return ts.isCallExpression(node) && names.has(propertyName(node.expression));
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

const categories = [
  {
    name: "tag-bearing superclass construction",
    files: legacyGuiFiles,
    hit: (node) =>
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.SuperKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]),
    ceilings: {
      "sdk/gui/listbox.ts": 1,
      "sdk/gui/menu.ts": 1,
      "sdk/gui/surface.ts": 2,
      "sdk/gui/toolkit.ts": 44,
      "sdk/gui/window-surface.ts": 6,
    },
  },
  {
    name: "attachPlatform compatibility handoff",
    files: [...guiFiles, ...programFiles],
    hit: (node) => isCallNamed(node, new Set(["attachPlatform"])),
    ceilings: {
      "js/taskbar/quick-launch.ts": 1,
      "js/taskbar/start-menu.ts": 5,
      "js/taskbar/task-buttons.ts": 5,
      "js/taskbar/tray.ts": 7,
      "js/taskbar/volume.ts": 1,
    },
  },
  {
    name: "class-shaped GUI operation",
    files: guiFiles,
    hit: (node) =>
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === "classList" || node.name.text === "cls"),
    ceilings: { "sdk/gui/toolkit.ts": 31, "sdk/gui/window-surface.ts": 21 },
  },
  {
    name: "selector-shaped GUI operation",
    files: guiFiles,
    hit: (node) =>
      isCallNamed(node, new Set(["querySelector", "querySelectorAll", "closest", "matches"])),
    ceilings: {
      "sdk/gui/toolkit.ts": 7,
      "sdk/gui/window-surface.ts": 5,
    },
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
      "sdk/gui/menu.ts": 1,
      "sdk/gui/surface.ts": 1,
      "sdk/gui/toolkit.ts": 86,
      "sdk/gui/window-surface.ts": 27,
    },
  },
  {
    name: "raw style access in GUI",
    files: guiFiles,
    hit: (node) => ts.isPropertyAccessExpression(node) && node.name.text === "style",
    ceilings: {
      "sdk/gui/menu.ts": 2,
      "sdk/gui/surface.ts": 5,
      "sdk/gui/toolkit.ts": 38,
      "sdk/gui/window-surface.ts": 34,
    },
  },
  {
    name: "native browser type in GUI",
    files: guiFiles,
    hit: (node) => ts.isIdentifier(node) && NATIVE_TYPES.has(node.text),
    ceilings: {
      "sdk/gui/desktop.ts": 1,
      "sdk/gui/inline-completion.ts": 3,
      "sdk/gui/listbox.ts": 5,
      "sdk/gui/menu.ts": 8,
      "sdk/gui/style-rule.ts": 3,
      "sdk/gui/surface.ts": 7,
      "sdk/gui/taskbar.ts": 2,
      "sdk/gui/toolkit.ts": 76,
      "sdk/gui/window-surface.ts": 32,
    },
  },
  {
    name: "native listener in GUI",
    files: guiFiles,
    hit: (node) => isCallNamed(node, new Set(["addEventListener", "removeEventListener"])),
    ceilings: {
      "sdk/gui/inline-completion.ts": 6,
      "sdk/gui/listbox.ts": 2,
      "sdk/gui/menu.ts": 2,
      "sdk/gui/surface.ts": 2,
      "sdk/gui/toolkit.ts": 22,
      "sdk/gui/window-surface.ts": 4,
    },
  },
];

const failures = [];
for (const category of categories) {
  const actual = new Map();
  for (const file of category.files) {
    let count = 0;
    const visit = (node) => {
      if (category.hit(node)) count++;
      ts.forEachChild(node, visit);
    };
    visit(source(file));
    if (count) actual.set(relative(root, file), count);
  }
  const expected = new Map(Object.entries(category.ceilings));
  const names = new Set([...actual.keys(), ...expected.keys()]);
  for (const file of [...names].sort()) {
    const got = actual.get(file) ?? 0;
    const ceiling = expected.get(file) ?? 0;
    if (got > ceiling) failures.push(`${category.name}: ${file}: ${got} > ceiling ${ceiling}`);
    if (got < ceiling) {
      failures.push(
        `${category.name}: ${file}: ${got} < ceiling ${ceiling}; lower the delete-only ceiling`,
      );
    }
  }
}

const contract = source(contractPath);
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
  for (const finding of [...new Set(contractFailures)].sort()) {
    failures.push(`closed renderer contract: ${finding}`);
  }
}

const toolkitPath = join(guiRoot, "toolkit.ts");
for (const statement of source(toolkitPath).statements) {
  if (
    ts.isInterfaceDeclaration(statement) &&
    (statement.name.text === "WindowChrome" || statement.name.text === "KeyInfo")
  ) {
    failures.push(
      `renderer-neutral window contract: ${statement.name.text} must live in sdk/gui/window-chrome.ts`,
    );
  }
}

const retainedBarrelPath = join(guiRoot, "retained-widgets.ts");
for (const statement of source(retainedBarrelPath).statements) {
  if (ts.isClassDeclaration(statement)) {
    failures.push(
      `retained widget modules: ${statement.name?.text ?? "anonymous class"} must not live in retained-widgets.ts`,
    );
  }
}

for (const file of guiFiles) {
  const path = relative(root, file);
  if (!path.startsWith("sdk/gui/widgets/") || path.endsWith(".test.ts")) continue;
  const widgetClasses = source(file).statements.filter(
    (statement) =>
      ts.isClassDeclaration(statement) &&
      statement.name?.text !== "RStyleRefinement" &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
  if (widgetClasses.length > 1) {
    failures.push(
      `retained widget modules: ${path} exports multiple widget classes (${widgetClasses
        .map((statement) => statement.name?.text)
        .join(", ")})`,
    );
  }
}

const retainedToolkitSeams = new Set([
  "KeyInfo",
  "ReadSignal",
  "Signal",
  "WindowChrome",
  "computed",
  "effect",
  "signal",
  "untrack",
]);
for (const file of programFiles) {
  const imports = source(file).statements.filter(ts.isImportDeclaration);
  const usesRetained = imports.some(
    (statement) =>
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.endsWith("/retained-widgets.ts"),
  );
  if (!usesRetained) continue;
  for (const statement of imports) {
    if (
      !ts.isStringLiteralLike(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.endsWith("/toolkit.ts")
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      if (retainedToolkitSeams.has(imported)) {
        failures.push(
          `retained view legacy seam: ${relative(root, file)} imports ${imported} from toolkit.ts`,
        );
      }
    }
  }
}

if (failures.length) {
  console.error("✗ retained-boundary gate (#950):\n");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  `✓ retained-boundary gate: closed semantic renderer contract; ${categories.length} native/compatibility inventories frozen behind delete-only ceilings.`,
);
