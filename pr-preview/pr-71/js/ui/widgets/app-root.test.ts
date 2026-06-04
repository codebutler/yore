// AppRoot — inert-spec output (bun-testable, no DOM). Asserts the theme CSS-var
// overrides land on the wrapper's style:{}, the app-id/marker attrs are stamped,
// and the implicit-wrap leaves an explicit AppRoot untouched while wrapping a
// bare Window return. The DOM round-trip (vars inheriting into Window chrome) is
// a Playwright concern; here we assert the spec the renderer realizes.
import { test, expect } from "bun:test";
import { AppRoot, isAppRoot, implicitlyWrap, appContextFromSpec } from "./app-root.tsx";
import { Window } from "/js/platform/dom/renderer/widgets/window.tsx";

test("AppRoot puts theme CSS-var overrides on the wrapper style", () => {
  const root = AppRoot({
    id: "stickies",
    theme: { "--cb-titlebar-bg": "rgb(255 224 100)", "--cb-close-tint": "rgb(60 50 0 / 0.7)" },
  });
  expect(root._pcui).toBe("el");
  expect(root.style?.["--cb-titlebar-bg"]).toBe("rgb(255 224 100)");
  expect(root.style?.["--cb-close-tint"]).toBe("rgb(60 50 0 / 0.7)");
});

test("AppRoot stamps the app-root marker + app id", () => {
  const root = AppRoot({ id: "amp" });
  expect(root.attrs?.["data-app-root"]).toBe("");
  expect(root.attrs?.["data-app-id"]).toBe("amp");
  expect(isAppRoot(root)).toBe(true);
  expect(appContextFromSpec(root)).toEqual({ id: "amp" });
});

test("no theme → empty var set (wrapper still valid)", () => {
  const root = AppRoot({ id: "calc" });
  // No --cb-* keys leak in when theme is absent.
  const styleKeys = Object.keys(root.style ?? {});
  expect(styleKeys.some((k) => k.startsWith("--cb-"))).toBe(false);
});

test("isAppRoot is false for a plain Window / non-spec", () => {
  expect(isAppRoot(Window({ title: "X", width: 100, height: 100 }))).toBe(false);
  expect(isAppRoot(null)).toBe(false);
  expect(isAppRoot("hi")).toBe(false);
  expect(appContextFromSpec(Window({ title: "X", width: 100, height: 100 }))).toBe(null);
});

test("implicitlyWrap wraps a bare Window in AppRoot({ id })", () => {
  const win = Window({ title: "Calc", width: 240, height: 320 });
  const wrapped = implicitlyWrap(win, "calc");
  expect(isAppRoot(wrapped)).toBe(true);
  expect(wrapped.attrs?.["data-app-id"]).toBe("calc");
  // The Window is the AppRoot's child.
  expect(wrapped.children).toBe(win);
});

test("implicitlyWrap does NOT double-wrap an explicit AppRoot", () => {
  const explicit = AppRoot({
    id: "stickies",
    theme: { "--cb-titlebar-bg": "rgb(255 224 100)" },
    children: Window({ title: "Note", width: 200, height: 200 }),
  });
  const wrapped = implicitlyWrap(explicit, "stickies");
  // Same object — no extra wrapper layer.
  expect(wrapped).toBe(explicit);
  expect(wrapped.style?.["--cb-titlebar-bg"]).toBe("rgb(255 224 100)");
});
