import { test, expect } from "bun:test";
import { transform } from "./sucrase.mjs";

test("strips TS types", () => {
  const out = transform("const x: number = 1; export {};", { transforms: ["typescript"] });
  expect(out.code).toContain("const x = 1");
  expect(out.code).not.toContain(": number");
});

test("compiles JSX with automatic runtime + import source", () => {
  const out = transform("const e = <div id='a'/>;", {
    transforms: ["typescript", "jsx"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    // production:true emits the stable `jsx`/`jsxs` automatic runtime
    // (jsx-runtime); production:false emits `jsxDEV` (jsx-dev-runtime),
    // which we don't ship a re-export for in Phase 0.
    production: true,
  });
  expect(out.code).toContain("/js/lib/pc-ui/jsx-runtime");
  expect(out.code).toContain("jsx");
});
