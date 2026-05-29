// @ts-nocheck
import { test, expect } from "bun:test";
import { layoutStyleString } from "./layout-props.js";

test("returns empty when no layout props set", () => {
  expect(layoutStyleString({})).toBe("");
  expect(layoutStyleString({ label: "C", onClick: () => {} })).toBe("");
});

test("legacy span shorthand → grid-column: span N", () => {
  expect(layoutStyleString({ span: 2 })).toBe("grid-column: span 2");
  expect(layoutStyleString({ span: 3 })).toBe("grid-column: span 3");
});

test("explicit gridCol takes precedence over legacy span", () => {
  // When both are present, gridCol wins (matches our docs).
  const out = layoutStyleString({ span: 2, gridCol: { start: 1, span: 4 } });
  expect(out).toBe("grid-column: 1 / span 4");
});

test("gridCol shapes stringify correctly", () => {
  expect(layoutStyleString({ gridCol: 2 })).toBe("grid-column: 2");
  expect(layoutStyleString({ gridCol: { start: 2, span: 3 } })).toBe("grid-column: 2 / span 3");
  expect(layoutStyleString({ gridCol: { start: 2, end: 5 } })).toBe("grid-column: 2 / 5");
  expect(layoutStyleString({ gridCol: { span: 2 } })).toBe("grid-column: span 2");
  expect(layoutStyleString({ gridCol: "2 / 4" })).toBe("grid-column: 2 / 4");
});

test("gridRow shapes stringify correctly", () => {
  expect(layoutStyleString({ gridRow: 1 })).toBe("grid-row: 1");
  expect(layoutStyleString({ gridRow: { start: 1, span: 2 } })).toBe("grid-row: 1 / span 2");
});

test("alignSelf and justifySelf pass through as-is", () => {
  expect(layoutStyleString({ alignSelf: "center" })).toBe("align-self: center");
  expect(layoutStyleString({ justifySelf: "stretch" })).toBe("justify-self: stretch");
});

test("multiple layout props join with semicolons", () => {
  const out = layoutStyleString({
    gridCol: { start: 2, span: 3 },
    gridRow: { start: 1, span: 2 },
    alignSelf: "center",
  });
  expect(out).toBe("grid-column: 2 / span 3; grid-row: 1 / span 2; align-self: center");
});

test("null/undefined gridCol does not emit", () => {
  expect(layoutStyleString({ gridCol: null })).toBe("");
  expect(layoutStyleString({ gridCol: undefined })).toBe("");
});

test("non-layout props are ignored", () => {
  expect(layoutStyleString({ label: "Hi", variant: "subtle", onClick: () => {} })).toBe("");
});
