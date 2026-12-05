import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectImportGraph } from "./import-graph.mjs";

function inspect(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "yore-import-guard-"));
  try {
    for (const [name, source] of Object.entries(files)) writeFileSync(join(root, name), source);
    return inspectImportGraph({
      root,
      entries: ["entry.ts"],
      forbidden: (name: string) => name === "browser.ts",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("transitive browser imports fail through every supported dependency form", () => {
  for (const edge of [
    'import "./browser.ts";',
    'import type { Value } from "./browser.ts";',
    'import { type Value, value } from "./browser.ts";',
    'export * from "./browser.ts";',
    'export type { Value } from "./browser.ts";',
    'type Value = import("./browser.ts").Value;',
    'const load = () => import("./browser.ts");',
    'import value = require("./browser.ts");',
    'const value = require("./browser.ts");',
    // A module URL named relative to this module is a literal dependency,
    // whatever query a retry puts on it.
    'const load = () => import(new URL("./browser.ts", import.meta.url).href);',
    'const load = () => import(new URL("./browser.ts?retry=1", import.meta.url).href);',
    'const load = () => import(new URL("./browser.ts#again", import.meta.url));',
  ]) {
    const result = inspect({
      "entry.ts": 'export * from "./middle.ts";',
      "middle.ts": edge,
      "browser.ts": "export const value = 1; export type Value = number;",
    });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("entry.ts:1 -> middle.ts:1");
    expect(result.failures[0]).toContain("forbidden dependency browser.ts");
  }
});

test("computed imports, unresolved files and browser library references fail closed", () => {
  for (const source of [
    "import(target);",
    "require(target);",
    "import(new URL(name, import.meta.url).href);",
    'import(new URL("./entry.ts", base).href);',
    'import(new URL("./entry.ts", import.meta.url).pathname);',
    'import "./missing.ts";',
    '/// <reference lib="dom" />',
  ])
    expect(inspect({ "entry.ts": source }).failures.length).toBeGreaterThan(0);
});

test("a declaration sibling cannot conceal a runtime browser dependency", () => {
  const result = inspect({
    "entry.ts": 'import "./helper.js";',
    "helper.d.ts": "export {};",
    "helper.js": 'import "./browser.ts";',
    "browser.ts": "export {};",
  });
  expect(result.failures.some((failure: string) => failure.includes("helper.js:1"))).toBe(true);
});

test("cycles terminate and neutral type re-exports remain accepted", () => {
  const result = inspect({
    "entry.ts": 'export type { Value } from "./middle.ts";',
    "middle.ts": 'import type {} from "./entry.ts"; export type Value = number;',
  });
  expect(result.failures).toEqual([]);
  expect(result.files).toHaveLength(2);
});

test("skipping erased graphs does not hide a later runtime path", () => {
  const root = mkdtempSync(join(tmpdir(), "yore-import-guard-"));
  try {
    for (const [name, source] of Object.entries({
      "entry.ts": 'import type { Value } from "./middle.ts"; import { value } from "./middle.ts";',
      "middle.ts": 'export type Value = number; export { value } from "./browser.ts";',
      "browser.ts": "export const value = 1;",
    }))
      writeFileSync(join(root, name), source);
    const result = inspectImportGraph({
      root,
      entries: ["entry.ts"],
      traverseTypeOnly: false,
      forbidden: (name: string, dependency: { typeOnly?: boolean }) =>
        name === "browser.ts" && !dependency.typeOnly,
    });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("entry.ts:1 -> middle.ts:1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
