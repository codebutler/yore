import { test, expect } from "bun:test";
import { isTranspileTarget, transpileSource } from "./transpile.ts";

test("recognizes .ts and .tsx, ignores .js", () => {
  expect(isTranspileTarget("/js/test-apps/hello/index.tsx")).toBe(true);
  expect(isTranspileTarget("/js/ui/index.ts")).toBe(true);
  expect(isTranspileTarget("/sdk/platform/transpile.ts?v=1")).toBe(true);
  expect(isTranspileTarget("/js/foo.js")).toBe(false);
});

test("strips TS types from a .ts module", () => {
  const out = transpileSource("const x: number = 1; export {};", "/js/foo.ts");
  expect(out).toContain("const x = 1");
  expect(out).not.toContain(": number");
});

test("transpiles tsx to js referencing the jsx-runtime", () => {
  const out = transpileSource("export const App = () => <Box/>;", "/js/test-apps/hello/index.tsx");
  expect(out).toContain("/js/ui/jsx-runtime");
  expect(out).not.toContain("=> <Box");
});
