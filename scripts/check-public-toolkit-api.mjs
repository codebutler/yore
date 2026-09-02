#!/usr/bin/env bun
// #950 public toolkit API ratchet.
//
// This is intentionally checker-backed for the public surface: a public name
// is followed through toolkit.ts re-export aliases to its declaration, and
// only the declaration's public signature is inspected. Source-text scanning
// is limited to import paths/bindings, where the compiler's module graph is
// not needed and the path itself is the thing being retired.

import ts from "typescript-api";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  ALLOWED_APP_IMPLEMENTATION_IMPORTS,
  ALLOWED_PUBLIC_SIGNATURE_FINDINGS,
  ALLOWED_R_EXPORTS,
  ALLOWED_R_HELPER_EXPORTS,
  ALLOWED_RETAINED_BARREL_IMPORTS,
  ALLOWED_RETAINED_EXPORTS,
} from "./check-public-toolkit-api-allowlist.mjs";

const root = process.cwd();
const toolkitPath = "sdk/gui/toolkit.ts";
const nativeTypes = new Set([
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
  "Window",
]);

const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
if (config.error) {
  console.error(
    `✗ public toolkit API gate: could not read tsconfig.json (${config.error.messageText})`,
  );
  process.exit(1);
}
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
if (parsed.errors.length) {
  console.error("✗ public toolkit API gate: could not parse tsconfig.json:");
  for (const error of parsed.errors)
    console.error(`  ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  process.exit(1);
}

const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();
const toolkit = program.getSourceFile(toolkitPath);
const toolkitSymbol = toolkit && checker.getSymbolAtLocation(toolkit);
if (!toolkit || !toolkitSymbol) {
  console.error(`✗ public toolkit API gate: no compiler module for ${toolkitPath}`);
  process.exit(1);
}

const failures = [];
const publicExports = checker.getExportsOfModule(toolkitSymbol);

function resolvedDeclarations(symbol) {
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return resolved.getDeclarations?.() ?? [];
}

function declarationName(node) {
  const name = node.name;
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

function isPrivateMember(node) {
  return (
    node.name?.kind === ts.SyntaxKind.PrivateIdentifier ||
    node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword) === true
  );
}

// Return only nodes which can participate in an exported declaration's
// public type. Method/property bodies are intentionally omitted.
function publicSignatureRoots(declaration) {
  const roots = [];
  const add = (location, node) => roots.push([location, node]);

  if (ts.isClassDeclaration(declaration)) {
    for (const node of declaration.typeParameters ?? []) add("type-parameter", node);
    for (const node of declaration.heritageClauses ?? []) add("heritage", node);
    for (const member of declaration.members) {
      if (isPrivateMember(member)) continue;
      const label =
        declarationName(member) ?? (ts.isConstructorDeclaration(member) ? "constructor" : "member");
      if (/retained/i.test(label) && member.name) add(`${label}/name`, member.name);
      if (ts.isMethodDeclaration(member) || ts.isMethodSignature(member)) {
        for (const node of member.typeParameters ?? []) add(`${label}/type-parameter`, node);
        for (const [index, node] of member.parameters.entries())
          add(`${label}/parameter${index}`, node);
        if (member.type) add(`${label}/return`, member.type);
      } else if (
        ts.isPropertyDeclaration(member) ||
        ts.isPropertySignature(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
      ) {
        if (member.type) add(`${label}/type`, member.type);
        if (ts.isSetAccessorDeclaration(member)) {
          for (const [index, node] of member.parameters.entries())
            add(`${label}/parameter${index}`, node);
        }
      } else if (ts.isConstructorDeclaration(member)) {
        for (const [index, node] of member.parameters.entries())
          add(`${label}/parameter${index}`, node);
      } else if (
        ts.isIndexSignatureDeclaration(member) ||
        ts.isCallSignatureDeclaration(member) ||
        ts.isConstructSignatureDeclaration(member)
      ) {
        add(label, member);
      }
    }
    return roots;
  }

  if (ts.isFunctionDeclaration(declaration)) {
    for (const node of declaration.typeParameters ?? []) add("type-parameter", node);
    for (const [index, node] of declaration.parameters.entries()) add(`parameter${index}`, node);
    if (declaration.type) add("return", declaration.type);
    return roots;
  }

  if (ts.isVariableStatement(declaration)) {
    for (const variable of declaration.declarationList.declarations) {
      if (variable.type) add(`${declarationName(variable) ?? "variable"}/type`, variable.type);
    }
    return roots;
  }

  // Interfaces, type aliases, and exported declarations with no executable
  // body are already just signature syntax.
  return [["declaration", declaration]];
}

function signatureFindings(exportName, declaration) {
  const findings = new Set();
  for (const [location, rootNode] of publicSignatureRoots(declaration)) {
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        if (/retained/i.test(node.text)) {
          findings.add(`${exportName}|${location}|retained|${node.text}`);
        }
        if (nativeTypes.has(node.text)) {
          findings.add(`${exportName}|${location}|dom|${node.text}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(rootNode);
  }
  return findings;
}

for (const exported of publicExports) {
  const name = exported.getName();
  const isWidgetR = /^R[A-Z]/.test(name) && !/^(?:ReadSignal|RichText)/.test(name);
  if (isWidgetR && !ALLOWED_R_EXPORTS.has(name)) {
    failures.push(`new public R export: ${name}`);
  }
  if (/^r[A-Z]/.test(name) && !ALLOWED_R_HELPER_EXPORTS.has(name)) {
    failures.push(`new public r helper export: ${name}`);
  }
  if (
    /(?:Retained|mountRetained|bindRetained|retained)/.test(name) &&
    !ALLOWED_RETAINED_EXPORTS.has(name)
  ) {
    failures.push(`new public retained export: ${name}`);
  }

  for (const declaration of resolvedDeclarations(exported)) {
    for (const finding of signatureFindings(name, declaration)) {
      if (!ALLOWED_PUBLIC_SIGNATURE_FINDINGS.has(finding)) {
        failures.push(`new public signature finding: ${finding}`);
      }
    }
  }
}

function sourceFiles() {
  const result = spawnSync("git", ["ls-files", "js", "sdk"], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    failures.push(`could not enumerate source files: ${result.stderr.trim()}`);
    return [];
  }
  return result.stdout.split("\0").filter(Boolean).length
    ? result.stdout.split("\n").filter((file) => /\.(?:js|ts|tsx)$/.test(file))
    : [];
}

function parseSource(path) {
  const text = readFileSync(path, "utf8");
  return ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.ES2022,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

const files = sourceFiles();
for (const file of files) {
  // The app-side boundary is all of js/, including shared shell modules. SDK
  // internals are handled by the public export/signature graph above.
  if (!file.startsWith("js/")) continue;
  const source = parseSource(file);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const module = statement.moduleSpecifier.text;
    if (!(module.includes("sdk/gui/widgets/") || module.endsWith("retained-widgets.ts"))) continue;

    const key = `${file}|${module}`;
    const allowed = ALLOWED_APP_IMPLEMENTATION_IMPORTS.get(key);
    const bindings = statement.importClause.namedBindings;
    const actual = [];
    if (!bindings || !ts.isNamedImports(bindings)) {
      actual.push("*");
    } else {
      for (const element of bindings.elements) {
        actual.push(`${(element.propertyName ?? element.name).text}=${element.name.text}`);
      }
    }
    if (!allowed) {
      failures.push(`new direct application implementation import: ${key}`);
      continue;
    }
    for (const binding of actual) {
      if (!allowed.includes(binding))
        failures.push(`new direct application binding: ${key}|${binding}`);
    }
  }
}

// The barrel itself is transitional. Keep its current import identities
// explicit so a new consumer cannot quietly extend its lifetime.
for (const file of files) {
  const source = parseSource(file);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const module = statement.moduleSpecifier.text;
    if (!module.endsWith("retained-widgets.ts")) continue;
    const key = `${file}|${module}`;
    if (!ALLOWED_RETAINED_BARREL_IMPORTS.has(key)) {
      failures.push(`new retained-widgets import: ${key}`);
    }
  }
}

if (failures.length) {
  console.error("✗ public toolkit API gate (#950):");
  for (const failure of [...new Set(failures)].sort()) console.error(`  ${failure}`);
  process.exit(1);
}

const rExports = publicExports.filter(
  (symbol) =>
    /^R[A-Z]/.test(symbol.getName()) && !/^(?:ReadSignal|RichText)/.test(symbol.getName()),
).length;
const rHelpers = publicExports.filter((symbol) => /^r[A-Z]/.test(symbol.getName())).length;
const retainedExports = publicExports.filter((symbol) =>
  /Retained|mountRetained|bindRetained|retained/.test(symbol.getName()),
).length;
console.log(
  `✓ public toolkit API gate: ${rExports} R exports, ${rHelpers} r helpers, ${retainedExports} retained exports, and transitional direct-import paths remain explicitly inventoried.`,
);
