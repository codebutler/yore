import { test, expect } from "bun:test";
import { isTranspileTarget, transpileSource } from "./transpile.ts";

test("recognizes .ts and .tsx, ignores .js", () => {
  expect(isTranspileTarget("/js/apps/hello/index.tsx")).toBe(true);
  expect(isTranspileTarget("/js/lib/pc-ui/index.ts")).toBe(true);
  expect(isTranspileTarget("/js/system/boot.ts?v=1")).toBe(true);
  expect(isTranspileTarget("/js/foo.js")).toBe(false);
});

test("transpiles tsx to js referencing the jsx-runtime", () => {
  const out = transpileSource("export const App = () => <Box/>;", "/js/apps/hello/index.tsx");
  expect(out).toContain("/js/lib/pc-ui/jsx-runtime");
  expect(out).not.toContain("=> <Box");
});
