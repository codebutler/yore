import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { isTranspileTarget, transpileSource } from "./transpile.ts";

test("recognizes .ts and .tsx, ignores .js", () => {
  expect(isTranspileTarget("/apps/hello/index.tsx")).toBe(true);
  expect(isTranspileTarget("/sdk/gui/toolkit.ts")).toBe(true);
  expect(isTranspileTarget("/sdk/platform/transpile.ts?v=1")).toBe(true);
  expect(isTranspileTarget("/shell/foo.js")).toBe(false);
});

test("strips TS types from a .ts module", () => {
  const out = transpileSource("const x: number = 1; export {};", "/shell/foo.ts");
  expect(out).toContain("const x = 1");
  expect(out).not.toContain(": number");
});

test("a .tsx is type-stripped like a .ts", () => {
  const out = transpileSource("export const n: number = 1;", "/apps/hello/index.tsx");
  expect(out).toContain("export const n = 1");
});

test("JSX is a transpile error naming the file, not a missing runtime module", () => {
  // There is no JSX runtime: views are fluent widget builders.
  expect(() =>
    transpileSource("export const App = () => <Box/>;", "/apps/hello/index.tsx"),
  ).toThrow("/apps/hello/index.tsx");
});

test("keeps native ES operations and class fields", () => {
  const out = transpileSource(
    "class Base { x = 1 } class Child extends Base { x: number; y = this?.x ?? 2 } export { Child };",
    "/shell/native.ts",
  );
  expect(out).toContain("this?.x ?? 2");
  expect(out).toContain("x;");
  expect(out).toContain("y =");
  expect(out).not.toContain("_optionalChain");
  expect(out).not.toContain("_nullishCoalesce");
  expect(out).not.toContain("__init");
});

test("native class fields define own properties without calling an inherited setter", () => {
  const out = transpileSource(
    "class Base { set value(v: number) { this.called = v } } class Child extends Base { value = 1 } return new Child();",
    "/shell/fields.ts",
  );
  const child = new Function(out)() as { value: number; called?: number };
  expect(child.value).toBe(1);
  expect(Object.hasOwn(child, "value")).toBe(true);
  expect(child.called).toBeUndefined();
});

test("service worker transform options stay in sync with the testable twin", () => {
  const options = (source: string) => {
    const match = source.match(/transform\(src, \{([\s\S]*?)\n\s*\}\)/);
    if (!match) throw new Error("Sucrase transform options not found");
    return match[1].replace(/\/\/.*$/gm, "").replace(/\s+/g, "");
  };
  const twin = readFileSync(new URL("./transpile.ts", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  expect(options(worker)).toBe(options(twin));
});
