import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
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

test("JSX in a .tsx compiles to the React bindings' h(…), keeping the h import", () => {
  const out = transpileSource(
    'import { Box, Fragment, h } from "../../sdk/gui/react.ts";\nexport const App = () => <><Box gap={4}>hi</Box></>;',
    "/apps/hello/index.tsx",
  );
  expect(out).toContain('import { Box, Fragment, h } from "../../sdk/gui/react.ts"');
  expect(out).toContain("h(Fragment, null");
  expect(out).toContain("h(Box, { gap: 4,}");
  expect(out).not.toContain("__self");
});

test("JSX in a .ts is a transpile error naming the file", () => {
  expect(() => transpileSource("export const App = () => <Box/>;", "/apps/hello/index.ts")).toThrow(
    "/apps/hello/index.ts",
  );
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
  const child: unknown = runInNewContext(`(() => { ${out} })()`);
  if (typeof child !== "object" || child === null) throw new Error("Expected a Child instance");
  expect(Reflect.get(child, "value")).toBe(1);
  expect(Object.hasOwn(child, "value")).toBe(true);
  expect(Reflect.get(child, "called")).toBeUndefined();
});

test("uninitialized and declared fields keep native semantics", () => {
  const out = transpileSource(
    "class Fields { x: number; declare y: number; } return new Fields();",
    "/shell/fields.ts",
  );
  const fields: unknown = runInNewContext(`(() => { ${out} })()`);
  if (typeof fields !== "object" || fields === null) throw new Error("Expected a Fields instance");
  expect(Object.hasOwn(fields, "x")).toBe(true);
  expect(Reflect.get(fields, "x")).toBeUndefined();
  expect(Object.hasOwn(fields, "y")).toBe(false);
});

test("native field initializers run before parameter-property assignments", () => {
  const out = transpileSource(
    "class Fields { w = this.a + 1; constructor(public a: number) {} } return new Fields(2);",
    "/shell/fields.ts",
  );
  const fields: unknown = runInNewContext(`(() => { ${out} })()`);
  if (typeof fields !== "object" || fields === null) throw new Error("Expected a Fields instance");
  expect(Reflect.get(fields, "a")).toBe(2);
  expect(Number.isNaN(Reflect.get(fields, "w"))).toBe(true);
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

test("other Sucrase paths keep native ES transforms disabled too", () => {
  for (const path of [
    "../../vite.config.mts",
    "../../scripts/check-ts-import-extensions.mjs",
    "../../apps/legacy-classic-worker-syntax.test.ts",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source).toMatch(/transforms:[^\n]+\n\s*disableESTransforms: true,/);
  }
});
