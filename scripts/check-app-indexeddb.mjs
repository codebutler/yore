#!/usr/bin/env bun
// App IndexedDB hygiene gate (issue #2558, Phase 4).
//
// Apps must persist data through the VFS (`sdk/system/files.ts`, including
// `openWrite` for streaming/large files) or `sdk/system/database.ts`, never by
// touching raw `indexedDB` or Web IndexedDB globals/types directly.
//
// Walks the TypeScript AST across production sources under `apps/` (excluding
// `*.test.*`) so comments and ordinary prose/strings (such as
// `workerPersistentStore() === "indexeddb"` or Emscripten's `IDBFS`) do not
// false-positive, while bare references, `globalThis.indexedDB`,
// `globalThis["indexedDB"]`, `IDB*` types, and structural facades are rejected.
// There is no ledger: zero hits.
//
// `--root <dir>` scans another tree (the gate's own test). Wired into
// `bun run typecheck`; `.oxlintrc.json` enforces the matching
// `no-restricted-globals` rule under `bun run lint`.

import ts from "typescript-api";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const BANNED_INDEXEDDB_NAMES = new Set([
  "indexedDB",
  "webkitIndexedDB",
  "mozIndexedDB",
  "msIndexedDB",
  "IDBFactory",
  "IDBDatabase",
  "IDBRequest",
  "IDBOpenDBRequest",
  "IDBTransaction",
  "IDBObjectStore",
  "IDBIndex",
  "IDBCursor",
  "IDBCursorWithValue",
  "IDBKeyRange",
  "IDBVersionChangeEvent",
]);

const EXTENSIONS = /\.(?:ts|tsx|js|mjs)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|js|mjs)$/;

/**
 * Scan one source file's AST for raw IndexedDB usage.
 * @param {string} sourceText
 * @param {string} [fileName]
 * @returns {{ line: number; column: number; name: string }[]}
 */
export function findIndexedDbUsage(sourceText, fileName = "fixture.ts") {
  const kind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : fileName.endsWith(".js") || fileName.endsWith(".mjs")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.ES2022, true, kind);
  /** @type {{ line: number; column: number; name: string }[]} */
  const hits = [];

  /** @param {ts.Node} node @param {string} name */
  const record = (node, name) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    hits.push({ line: line + 1, column: character + 1, name });
  };

  /** @param {ts.Node} node @returns {void} */
  const visit = (node) => {
    if (ts.isIdentifier(node) && BANNED_INDEXEDDB_NAMES.has(node.text)) {
      record(node, node.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      BANNED_INDEXEDDB_NAMES.has(node.argumentExpression.text)
    ) {
      record(node.argumentExpression, node.argumentExpression.text);
    } else if (
      ts.isComputedPropertyName(node) &&
      ts.isStringLiteralLike(node.expression) &&
      BANNED_INDEXEDDB_NAMES.has(node.expression.text)
    ) {
      record(node.expression, node.expression.text);
    } else if (
      (ts.isPropertyAssignment(node) ||
        ts.isPropertySignature(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
      ts.isStringLiteral(node.name) &&
      BANNED_INDEXEDDB_NAMES.has(node.name.text)
    ) {
      record(node.name, node.name.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return hits;
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (EXTENSIONS.test(entry) && !TEST_FILE.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Scan all production app files under `<root>/apps`.
 * @param {string} root
 */
export function scanAppsIndexedDb(root) {
  const appsDir = join(root, "apps");
  if (!existsSync(appsDir)) return { fileCount: 0, findings: [] };
  const files = walk(appsDir);
  /** @type {{ file: string; line: number; column: number; name: string }[]} */
  const findings = [];
  for (const file of files) {
    const rel = relative(root, file);
    for (const hit of findIndexedDbUsage(readFileSync(file, "utf8"), rel)) {
      findings.push({ file: rel, ...hit });
    }
  }
  return { fileCount: files.length, findings };
}

if (import.meta.main) {
  const rootAt = process.argv.indexOf("--root");
  const root =
    rootAt >= 0 ? (process.argv[rootAt + 1] ?? "") : new URL("..", import.meta.url).pathname;
  const { fileCount, findings } = scanAppsIndexedDb(root);
  if (findings.length) {
    console.error(
      "✗ app IndexedDB gate: raw indexedDB usage is banned under apps/ — use sdk/system/files.ts (VFS/openWrite) or sdk/system/database.ts:",
    );
    for (const f of findings) {
      console.error(`  ${f.file}:${String(f.line)}:${String(f.column)}: ${f.name}`);
    }
    process.exit(1);
  }
  console.log(
    `✓ app IndexedDB gate: ${String(fileCount)} production app files checked, no raw indexedDB usage.`,
  );
}
