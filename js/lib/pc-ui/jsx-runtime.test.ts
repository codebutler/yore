import { test, expect } from "bun:test";
import { jsx, jsxs, Fragment } from "./jsx-runtime.ts";

// The CUSTOM inert-spec jsx (NOT Solid's, which RESOLVED function children at
// build time and broke reactive bindings). jsx(Widget, props) calls the widget
// → returns its spec; a FUNCTION child survives VERBATIM (the property the
// renderer needs to wire it as a reactive slot). The DOM behaviour is proven
// end-to-end by reactive-e2e / hello-e2e.

type Spec = { _pcui?: string; tag?: string; children?: unknown; attrs?: unknown; got?: unknown };

test("jsx calls a widget function with its props and returns its spec", () => {
  const Widget = (p: Record<string, unknown>): unknown => ({ _pcui: "el", tag: "div", got: p });
  const out = jsx(Widget, { a: 1, children: "hi" }) as Spec;
  expect(out._pcui).toBe("el");
  expect(out.got).toEqual({ a: 1, children: "hi" });
});

test("a FUNCTION child is preserved verbatim (NOT invoked/resolved) — the reactivity-critical property", () => {
  let called = false;
  const fn = (): string => {
    called = true;
    return "x";
  };
  const echo = (p: Record<string, unknown>): unknown => p; // returns props
  const out = jsx(echo, { children: fn }) as Spec;
  expect(out.children).toBe(fn); // same reference, not a resolved string
  expect(called).toBe(false); // jsx must NOT have called it
});

test("jsxs is the same builder as jsx (static-children variant)", () => {
  expect(jsxs).toBe(jsx);
});

test("Fragment returns its children verbatim (no wrapper element)", () => {
  const kids = ["a", "b"];
  expect(Fragment({ children: kids })).toBe(kids);
});

test("intrinsic string tag → minimal inert ElementSpec (style/class lifted, rest → attrs)", () => {
  const out = jsx("div", {
    style: { color: "red" },
    class: "c",
    id: "x",
    children: "k",
  }) as Spec & { style?: unknown; class?: unknown };
  expect(out._pcui).toBe("el");
  expect(out.tag).toBe("div");
  expect(out.style).toEqual({ color: "red" });
  expect(out.class).toBe("c");
  expect(out.children).toBe("k");
  expect(out.attrs).toEqual({ id: "x" });
});
