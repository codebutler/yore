import { test, expect } from "bun:test";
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
