import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findIndexedDbUsage } from "./check-app-indexeddb.mjs";

const GATE = new URL("./check-app-indexeddb.mjs", import.meta.url).pathname;

function withTempTree(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "app-indexeddb-gate-"));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("rejects bare indexedDB, typeof indexedDB, globalThis/self property access, bracket access, and IDB types", () => {
  const source = [
    'const req = indexedDB.open("foo");',
    'const has = typeof indexedDB !== "undefined";',
    "const g = globalThis.indexedDB;",
    'const b = self["indexedDB"];',
    "type Db = IDBDatabase;",
    'const facade = { "indexedDB": null, ["IDBKeyRange"]: null };',
    "export { req, has, g, b, facade };",
  ].join("\n");

  expect(findIndexedDbUsage(source)).toEqual([
    { line: 1, column: 13, name: "indexedDB" },
    { line: 2, column: 20, name: "indexedDB" },
    { line: 3, column: 22, name: "indexedDB" },
    { line: 4, column: 16, name: "indexedDB" },
    { line: 5, column: 11, name: "IDBDatabase" },
    { line: 6, column: 18, name: "indexedDB" },
    { line: 6, column: 38, name: "IDBKeyRange" },
  ]);
});

test("allows comments, ordinary strings, Emscripten IDBFS, and VFS/database SDK calls", () => {
  const source = [
    "// Formerly used indexedDB; now uses VFS openWrite.",
    "/* IDBDatabase is banned under apps/ */",
    'const store = workerPersistentStore() === "indexeddb" ? "idb" : "vfs";',
    'const msg = "indexedDB is not used here";',
    "const fs = Module.IDBFS ?? FS.filesystems.IDBFS;",
    "export { store, msg, fs };",
  ].join("\n");

  expect(findIndexedDbUsage(source)).toEqual([]);
});

test("CLI gate fails on production app violation and passes when clean or only in tests", () => {
  withTempTree((root) => {
    mkdirSync(join(root, "apps/demo"), { recursive: true });
    // Test files are exempt.
    writeFileSync(
      join(root, "apps/demo/storage.test.ts"),
      'export const fake = globalThis["indexedDB"];\n',
    );
    writeFileSync(join(root, "apps/demo/storage.ts"), 'export const mode = "indexeddb";\n');

    const clean = Bun.spawnSync(["bun", GATE, "--root", root]);
    expect(clean.exitCode).toBe(0);
    expect(clean.stdout.toString()).toContain("1 production app files checked");

    // Introduce a production violation.
    writeFileSync(
      join(root, "apps/demo/storage.ts"),
      'export function open() { return indexedDB.open("demo"); }\n',
    );
    const dirty = Bun.spawnSync(["bun", GATE, "--root", root]);
    expect(dirty.exitCode).toBe(1);
    expect(dirty.stderr.toString()).toContain("apps/demo/storage.ts:1:33: indexedDB");
  });
});
