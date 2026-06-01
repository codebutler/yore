import { test, expect } from "bun:test";
import { buildModuleMap } from "./module-map.ts";

test("module map exposes pc-ui + jsx-runtime + pc-os facades", () => {
  const m = buildModuleMap();
  expect(m["pc-ui"]).toBeDefined();
  expect(m["/js/lib/pc-ui/jsx-runtime"]).toBeDefined();
  expect(m["pc-os/lifecycle"]).toBeDefined();
});

test("pc-os/menu exposes the imperative openMenu + openContextMenu", () => {
  const menu = buildModuleMap()["pc-os/menu"] as Record<string, unknown>;
  expect(typeof menu.openMenu).toBe("function");
  expect(typeof menu.openContextMenu).toBe("function");
});

test("pc-ui exposes the widget surface (sanity)", () => {
  const ui = buildModuleMap()["pc-ui"] as Record<string, unknown>;
  expect(typeof ui.Window).toBe("function");
  expect(typeof ui.Button).toBe("function");
  expect(typeof ui.Tree).toBe("function");
  expect(typeof ui.Statusbar).toBe("function");
});
