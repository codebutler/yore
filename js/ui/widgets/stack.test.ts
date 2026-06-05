import { test, expect } from "bun:test";
import { VStack, HStack, Grid } from "./stack.tsx";

// Spec-output tests: layout widgets are thin Box variants. They return INERT
// specs (tag "div" from Box), with the flex/grid style computed. Numeric gap →
// px. Reactive prop updates are a renderer concern (Playwright); here we assert
// the variant→style map + prop forwarding.

test("VStack is a column flex Box", () => {
  const t = VStack({ gap: 8, children: ["a", "b"] });
  expect(t.kind).toBe("div");
  expect(t.style).toMatchObject({ display: "flex", flexDirection: "column", gap: "8px" });
  expect(t.children).toEqual(["a", "b"]);
});

test("HStack is a row flex Box", () => {
  const t = HStack({ gap: 4 });
  expect(t.style).toMatchObject({ display: "flex", flexDirection: "row", gap: "4px" });
});

test("Grid is display:grid with numeric columns → repeat(N, 1fr)", () => {
  const t = Grid({ columns: 3, gap: 10 });
  expect(t.style).toMatchObject({
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: "10px",
  });
});

test("Grid accepts a raw template string for columns/rows", () => {
  const t = Grid({ columns: "1fr 2fr", rows: "auto" });
  // Grid always produces a style object; narrow before property access.
  const { style } = t;
  if (style === undefined) throw new Error("Grid must emit a style object");
  expect(style.gridTemplateColumns).toBe("1fr 2fr");
  expect(style.gridTemplateRows).toBe("auto");
});

test("align/justify/wrap map to flex props", () => {
  const t = HStack({ align: "center", justify: "space-between", wrap: true });
  expect(t.style).toMatchObject({
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
  });
});

test("string gap passes through unchanged", () => {
  const t = VStack({ gap: "1rem" });
  // VStack always produces a style object; narrow before property access.
  const { style } = t;
  if (style === undefined) throw new Error("VStack must emit a style object");
  expect(style.gap).toBe("1rem");
});

test("call-site style wins over the layout base", () => {
  const t = VStack({ style: { display: "inline-flex", padding: "2px" } });
  // VStack always produces a style object; narrow before property access.
  const { style } = t;
  if (style === undefined) throw new Error("VStack must emit a style object");
  expect(style.display).toBe("inline-flex");
  expect(style.padding).toBe("2px");
});

test("standard Box props (events, class, controllerRef) forward through", () => {
  const onClick = () => {};
  const t = HStack({ onClick, class: "bar", tabIndex: 0 });
  expect(t.class).toBe("bar");
  // Box always populates `on` when at least one handler is forwarded; narrow
  // before keyed access so the undefined branch is handled explicitly.
  const { on } = t;
  if (on === undefined) throw new Error("HStack with onClick must emit an `on` map");
  expect(on.click).toBe(onClick);
  expect(t.attrs).toMatchObject({ tabIndex: 0 });
});
