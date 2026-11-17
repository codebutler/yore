#!/usr/bin/env bun
// #950 public toolkit API ratchet.
//
// This is intentionally checker-backed for the public surface: a public name
// is followed through toolkit.ts re-export aliases to its declaration, and
// only the declaration's public signature is inspected. Source-text scanning
// is limited to import paths/bindings, where the compiler's module graph is
// not needed and the path itself is the thing being retired.

import ts from "typescript-api";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isProgramPath } from "./program-roots.mjs";
import {
  ALLOWED_APP_IMPLEMENTATION_IMPORTS,
  ALLOWED_LEGACY_TOOLKIT_CLASS_DECLARATIONS,
  ALLOWED_LEGACY_TOOLKIT_IMPORTS,
  ALLOWED_PUBLIC_SIGNATURE_FINDINGS,
  ALLOWED_R_EXPORTS,
  ALLOWED_R_HELPER_EXPORTS,
  ALLOWED_RETAINED_EXPORTS,
} from "./check-public-toolkit-api-allowlist.mjs";

const root = process.cwd();
const toolkitPath = "sdk/gui/toolkit.ts";
const nativeTypes = new Set([
  "CanvasGradient",
  "CanvasPattern",
  "CanvasRenderingContext2D",
  "ImageBitmap",
  "ImageData",
  "OffscreenCanvas",
  "OffscreenCanvasRenderingContext2D",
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
const forbiddenCanvasFacadeMembers = new Set([
  "fillStyle",
  "strokeStyle",
  "globalAlpha",
  "globalCompositeOperation",
  "save",
  "restore",
  "reset",
  "setTransform",
  "translate",
  "scale",
  "rotate",
  "clearRect",
  "fillRect",
  "strokeRect",
  "beginPath",
  "closePath",
  "moveTo",
  "lineTo",
  "arc",
  "ellipse",
  "fill",
  "stroke",
  "clip",
  "quadraticCurveTo",
  "bezierCurveTo",
  "createLinearGradient",
  "createRadialGradient",
  "createConicGradient",
  "createPattern",
  "drawImage",
  "getImageData",
  "putImageData",
]);
const forbiddenWindowCompatibilityMembers = new Set([
  "applyHeight",
  "flag",
  "onGeomSettled",
  "setFlags",
  "setFrame",
  "setKeyHandler",
  "setTitle",
]);

const config = ts.readConfigFile("tsconfig.json", (path) => ts.sys.readFile(path));
if (config.error) {
  console.error(
    `✗ public toolkit API gate: could not read tsconfig.json (${ts.flattenDiagnosticMessageText(config.error.messageText, "\n")})`,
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
// The four natural class names now resolve to the semantic widget modules.
// Legacy DOM-backed classes are private modules and cannot be imported through
// the public toolkit entrypoint.
const legacyToolkitClassNames = new Set();

for (const statement of toolkit.statements) {
  if (!ts.isClassDeclaration(statement) || !statement.name) continue;
  const exported =
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  if (exported && !ALLOWED_LEGACY_TOOLKIT_CLASS_DECLARATIONS.has(statement.name.text)) {
    failures.push(`new class implementation in toolkit.ts: ${statement.name.text}`);
  }
}

/** @param {ts.Symbol | undefined} symbol */
function resolvedDeclarations(symbol) {
  if (!symbol) return [];
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return resolved.getDeclarations() ?? [];
}

/** @param {ts.Node & {readonly name?:ts.DeclarationName}} node */
function declarationName(node) {
  const name = node.name;
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

/** @param {ts.ClassElement} node */
function isPrivateMember(node) {
  return (
    node.name?.kind === ts.SyntaxKind.PrivateIdentifier ||
    (ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword)) ===
      true
  );
}

// Return only nodes which can participate in an exported declaration's
// public type. Method/property bodies are intentionally omitted.
/** @param {ts.Node} declaration @returns {[string,ts.Node][]} */
function publicSignatureRoots(declaration) {
  /** @type {[string,ts.Node][]} */
  const roots = [];
  /** @param {string} location @param {ts.Node} node */
  const add = (location, node) => {
    roots.push([location, node]);
  };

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
          add(`${label}/parameter${String(index)}`, node);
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
            add(`${label}/parameter${String(index)}`, node);
        }
      } else if (ts.isConstructorDeclaration(member)) {
        for (const [index, node] of member.parameters.entries())
          add(`${label}/parameter${String(index)}`, node);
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
    for (const [index, node] of declaration.parameters.entries())
      add(`parameter${String(index)}`, node);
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

/** @param {string} exportName @param {ts.Declaration} declaration */
function signatureFindings(exportName, declaration) {
  /** @type {Set<string>} */
  const findings = new Set();
  for (const [location, rootNode] of publicSignatureRoots(declaration)) {
    /** @param {ts.Node} node */
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        if (/retained/i.test(node.text)) {
          findings.add(`${exportName}|${location}|retained|${node.text}`);
        }
        const symbol = checker.getSymbolAtLocation(node);
        // An imported `Window` is an alias; judge the declaration it names.
        const target =
          symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        const semanticWindow =
          node.text === "Window" &&
          target
            ?.getDeclarations()
            ?.some((candidate) =>
              candidate
                .getSourceFile()
                .fileName.replaceAll("\\", "/")
                .endsWith("sdk/gui/internal/widgets/window.ts"),
            );
        if (nativeTypes.has(node.text) && !semanticWindow) {
          findings.add(`${exportName}|${location}|dom|${node.text}`);
        }
        if (node.text === "CanvasPainter") {
          for (const declaration of resolvedDeclarations(symbol)) {
            if (!ts.isInterfaceDeclaration(declaration)) continue;
            for (const member of declaration.members) {
              const memberName = declarationName(member);
              if (memberName && forbiddenCanvasFacadeMembers.has(memberName)) {
                findings.add(`${exportName}|${location}|canvas-facade|${memberName}`);
              }
            }
          }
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
    if (name === "Window" && ts.isClassDeclaration(declaration)) {
      for (const member of declaration.members) {
        const memberName = declarationName(member);
        if (memberName && forbiddenWindowCompatibilityMembers.has(memberName)) {
          failures.push(`legacy Window compatibility member: ${memberName}`);
        }
      }
    }
    for (const finding of signatureFindings(name, declaration)) {
      if (!ALLOWED_PUBLIC_SIGNATURE_FINDINGS.has(finding)) {
        failures.push(`new public signature finding: ${finding}`);
      }
    }
  }
}

function sourceFiles() {
  const result = spawnSync("git", ["ls-files", "sdk", "shell", "apps"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    failures.push(`could not enumerate source files: ${result.stderr.trim()}`);
    return [];
  }
  return result.stdout.split("\0").filter(Boolean).length
    ? result.stdout.split("\n").filter((file) => /\.(?:js|ts|tsx)$/.test(file) && existsSync(file))
    : [];
}

/** @param {string} path */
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
let legacyToolkitImports = 0;
for (const file of files) {
  const source = parseSource(file);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause.namedBindings;
    if (module.endsWith("toolkit.ts") && bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (!legacyToolkitClassNames.has(imported)) continue;
        legacyToolkitImports += 1;
        const key = `${file}|${imported}=${element.name.text}`;
        if (!ALLOWED_LEGACY_TOOLKIT_IMPORTS.has(key)) {
          failures.push(`new legacy toolkit class import: ${key}`);
        }
      }
    }
    // The direct implementation-import boundary is all program code (the
    // apps, the shell, sdk/{std,system,net,lib,wren}; scripts/program-roots.mjs).
    // Toolkit internals are handled by the public graph.
    if (!isProgramPath(file)) continue;
    if (!module.includes("sdk/gui/internal/widgets/")) continue;

    const key = `${file}|${module}`;
    const allowed = ALLOWED_APP_IMPLEMENTATION_IMPORTS.get(key);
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
const legacyToolkitClasses = toolkit.statements.filter(
  (statement) =>
    ts.isClassDeclaration(statement) &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
).length;
console.log(
  `✓ public toolkit API gate: ${String(rExports)} R exports, ${String(rHelpers)} r helpers, ${String(retainedExports)} retained exports, ${String(legacyToolkitClasses)} toolkit class implementations, ${String(legacyToolkitImports)} legacy class imports, and transitional direct-import paths remain explicitly inventoried.`,
);
