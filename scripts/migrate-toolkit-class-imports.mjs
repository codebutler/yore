#!/usr/bin/env bun
// Mechanical #950 import migration.
//
// This intentionally changes only the imported binding spans.  It does not
// print a new source file, so comments, whitespace, and the rest of the file
// remain byte-for-byte unchanged.

import ts from "typescript-api";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const LEGACY_TO_RETAINED = new Map([
  ["Widget", "RWidget"],
  ["Box", "RBox"],
  ["Window", "RWindow"],
  ["SplitView", "RSplitView"],
]);
const TOOLKIT_SUFFIX = "sdk/gui/toolkit.ts";
const root = process.cwd();

function usage() {
  return [
    "Usage: bun scripts/migrate-toolkit-class-imports.mjs [--write] <file.ts|file.tsx>...",
    "",
    "Migrates named Widget, Box, Window, and SplitView imports from sdk/gui/toolkit.ts.",
    "The default mode prints a plan/diff; pass --write to update files.",
  ].join("\n");
}

export function parseArgs(args) {
  let write = false;
  const paths = [];
  for (const arg of args) {
    if (arg === "--write") {
      write = true;
    } else if (arg === "--help" || arg === "-h") {
      return { help: true, write, paths };
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown argument: ${arg}`);
    } else {
      paths.push(arg);
    }
  }
  if (paths.length === 0) throw new Error("at least one .ts or .tsx path is required");
  return { help: false, write, paths };
}

function isInsideRoot(path) {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

function resolveInputPath(input) {
  const path = resolve(root, input);
  if (!isInsideRoot(path)) throw new Error(`path is outside the repository: ${input}`);
  if (!/\.(?:ts|tsx)$/.test(path)) throw new Error(`path must end in .ts or .tsx: ${input}`);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`file not found: ${input}`);

  // Do not allow a repository-looking symlink to make the command edit a
  // file outside the repository.
  const realPath = realpathSync(path);
  if (!isInsideRoot(realPath)) throw new Error(`path resolves outside the repository: ${input}`);
  return path;
}

function sourceKind(path) {
  return path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function importChange(element) {
  const imported = element.propertyName ?? element.name;
  const oldName = imported.text;
  const newName = LEGACY_TO_RETAINED.get(oldName);
  if (!newName) return null;

  // For `Box as Foo`, replace only `Box`, retaining the local app name.  For
  // `Box`, replace the complete local binding with `RBox as Box`.
  if (element.propertyName) {
    const sourceText = imported.getText();
    const replacement = ts.isStringLiteral(imported)
      ? `${sourceText[0]}${newName}${sourceText[sourceText.length - 1]}`
      : newName;
    return {
      start: imported.getStart(),
      end: imported.getEnd(),
      replacement,
      before: sourceText,
      after: replacement,
    };
  }
  return {
    start: element.name.getStart(),
    end: element.name.getEnd(),
    replacement: `${newName} as ${element.name.text}`,
    before: element.name.getText(),
    after: `${newName} as ${element.name.text}`,
  };
}

export function migrateSource(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, sourceKind(path));
  const changes = [];

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!statement.moduleSpecifier.text.endsWith(TOOLKIT_SUFFIX)) continue;

    const bindings = statement.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const change = importChange(element);
      if (change) changes.push(change);
    }
  }

  if (changes.length === 0) return { text, changes: [] };
  const sorted = [...changes].sort((a, b) => b.start - a.start);
  let migrated = text;
  for (const change of sorted) {
    migrated = migrated.slice(0, change.start) + change.replacement + migrated.slice(change.end);
  }
  return { text: migrated, changes };
}

function displayDiff(path, before, after, changes) {
  const lines = [`--- ${path}`, `+++ ${path}`];
  const beforeLines = before.split(/\r?\n/);
  for (const change of [...changes].sort((a, b) => a.start - b.start)) {
    const line = before.slice(0, change.start).split(/\r?\n/).length;
    lines.push(`@@ line ${line} @@`);
    lines.push(`- ${change.before}`);
    lines.push(`+ ${change.after}`);
  }
  // Keep the argument to this function meaningful to callers and make it
  // obvious if a future edit accidentally produces no source change.
  if (beforeLines.join("\n") === after.split(/\r?\n/).join("\n")) return "";
  return lines.join("\n");
}

export function migrateFiles(inputs, { write = false } = {}) {
  const files = inputs.map(resolveInputPath);
  const results = [];
  for (const path of files) {
    const before = readFileSync(path, "utf8");
    const result = migrateSource(path, before);
    if (result.changes.length > 0) {
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
      if (write) writeFileSync(path, result.text);
    }
  }
  return results;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
      return;
    }
  } catch (error) {
    console.error(`✗ ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }

  let results;
  try {
    results = migrateFiles(options.paths, { write: options.write });
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const mode = options.write ? "updated" : "would update";
  const bindingCount = results.reduce((total, result) => total + result.changes.length, 0);
  console.log(`${mode} ${results.length} file(s), ${bindingCount} import binding(s).`);
  if (!options.write) {
    for (const result of results) console.log(`\n${result.diff}`);
  }
}

if (import.meta.main) main();
