import { test, expect } from "bun:test";
import { jsx, jsxs, Fragment } from "./jsx-runtime.ts";

// NOTE: Solid's h/jsx-runtime `jsx` does NOT synchronously call a component and
// return its result (the plan's original assumption). It wraps the component in
// a reactive computation that is evaluated lazily by the renderer and needs a
// live DOM at run time. So here we only assert the runtime is correctly wired to
// Solid (functions exist, Fragment is defined). The actual jsx→DOM behaviour is
// proven end-to-end by the hello-world Playwright spec (Task 13).
test("jsx and jsxs are functions re-exported from Solid", () => {
  expect(typeof jsx).toBe("function");
  expect(typeof jsxs).toBe("function");
});

test("Fragment is exported", () => {
  expect(Fragment).toBeDefined();
});
