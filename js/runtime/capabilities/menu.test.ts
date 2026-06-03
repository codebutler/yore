import { test, expect } from "bun:test";
import { openMenu, openContextMenu } from "./menu.ts";

// The pc-os/menu facade is headless-importable (its host chain — menu-host →
// renderer → primitives-impl → tooltip — is side-effect-free at load), so we
// assert the imperative surface here directly. (The full SES module map is
// browser-only — it also wraps pc-os/vfs, whose v1 chain touches window at load
// — so the map wiring itself is verified in the browser e2es, not here.) The
// behavior of openMenuAt is covered by scripts/visual/menu-e2e.mjs.

test("pc-os/menu exposes the imperative open functions", () => {
  expect(typeof openMenu).toBe("function");
  expect(typeof openContextMenu).toBe("function");
});

test("openContextMenu takes (x, y, items)", () => {
  expect(openContextMenu.length).toBe(3);
});
