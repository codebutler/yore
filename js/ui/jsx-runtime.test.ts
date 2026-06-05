import { test, expect } from "bun:test";
import { jsx, jsxs, Fragment } from "./jsx-runtime.ts";
import { buildSpec } from "./primitives/spec.ts";

// The CUSTOM inert-spec jsx (NOT Solid's, which RESOLVED function children at
// build time and broke reactive bindings). jsx(Widget, props) calls the widget
// → returns its spec; a FUNCTION child survives VERBATIM (the property the
// renderer needs to wire it as a reactive slot). The DOM behaviour is proven
// end-to-end by reactive-e2e / hello-e2e.

type Spec = {
  _pcui?: string;
  kind?: string;
  children?: unknown;
  attrs?: Record<string, unknown>;
  on?: Record<string, unknown>;
  controllerRef?: unknown;
  style?: unknown;
  class?: unknown;
  got?: unknown;
};

// jsx() returns `unknown` by design (the inert-spec/SES boundary). This type
// predicate narrows the result for test assertions without any `as` cast.
function isSpec(v: unknown): v is Spec {
  return typeof v === "object" && v !== null;
}
function toSpec(v: unknown): Spec {
  if (!isSpec(v)) throw new TypeError(`expected object spec, got ${typeof v}`);
  return v;
}

test("jsx calls a widget function with its props and returns its spec", () => {
  const Widget = (p: Record<string, unknown>): unknown => ({ _pcui: "el", kind: "div", got: p });
  const out = toSpec(jsx(Widget, { a: 1, children: "hi" }));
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
  const out = toSpec(jsx(echo, { children: fn }));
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
  const out = toSpec(
    jsx("div", {
      style: { color: "red" },
      class: "c",
      id: "x",
      children: "k",
    }),
  );
  expect(out._pcui).toBe("el");
  expect(out.kind).toBe("div");
  expect(out.style).toEqual({ color: "red" });
  expect(out.class).toBe("c");
  expect(out.children).toBe("k");
  expect(out.attrs).toEqual({ id: "x" });
});

test("intrinsic delegates to buildSpec → events project to lowercase keys + controllerRef survives", () => {
  // The unification guarantee: a JSX intrinsic must wire events/controllerRef
  // EXACTLY as a primitive does (buildSpec), not silently drop them into attrs.
  const onClick = (): void => {};
  const onPointerDown = (): void => {};
  const onDragStart = (): void => {};
  const ref = (): void => {};
  const out = toSpec(
    jsx("div", {
      style: { padding: "4px" },
      title: "hi",
      onClick,
      onPointerDown,
      onDragStart,
      controllerRef: ref,
    }),
  );
  expect(out.kind).toBe("div");
  expect(out.style).toEqual({ padding: "4px" });
  expect(out.on?.click).toBe(onClick);
  expect(out.on?.pointerdown).toBe(onPointerDown);
  expect(out.on?.dragstart).toBe(onDragStart);
  expect(out.controllerRef).toBe(ref);
  // Event props + controllerRef must NOT leak into the inert attrs bag.
  expect(out.attrs).toEqual({ title: "hi" });
  expect(out.attrs?.onClick).toBeUndefined();
  expect(out.attrs?.controllerRef).toBeUndefined();
});

test("intrinsic spec is byte-identical to buildSpec for the same props", () => {
  const onClick = (): void => {};
  const ref = (): void => {};
  const props = {
    style: { color: "blue" },
    class: "z",
    title: "t",
    id: "i",
    onClick,
    controllerRef: ref,
    children: "kids",
  };
  const fromJsx = toSpec(jsx("span", props));
  // buildSpec returns ElementSpec, which satisfies Spec (all Spec fields are optional).
  const fromBuild: Spec = buildSpec("span", props, ["title", "id"]);
  expect(fromJsx).toEqual(fromBuild);
});
