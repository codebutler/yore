import { expect, test } from "bun:test";
import { inspectPopupTheme } from "./gecko-theme-probe.mjs";

test("popup theme boundary retains valid native and authored font observations", async () => {
  const checks: unknown[] = [];
  await inspectPopupTheme({
    evaluate: () => ({ popup: "VT323, monospace", first: "VT323", authored: "serif" }),
    check: (_name, condition) => {
      checks.push(condition);
    },
  });
  expect(checks).toEqual([true, true]);
});

test("popup theme boundary rejects malformed transport data before checking typography", async () => {
  let checked = false;
  expect(
    inspectPopupTheme({
      evaluate: () => ({ popup: "VT323", first: 42, authored: "serif" }),
      check: () => {
        checked = true;
      },
    }),
  ).rejects.toThrow();
  // Bun tracks its rejection matcher and returns void; retain a microtask yield.
  await Promise.resolve();
  expect(checked).toBe(false);
});
