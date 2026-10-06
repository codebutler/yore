import { expect, test } from "bun:test";
import { resolveRichTextMetrics, type RichMetricEnvironment } from "./rich-text-metrics.ts";
import { parseRichStyle } from "./rich-text-style.ts";

const environment: RichMetricEnvironment = {
  rootSize: 16,
  absoluteSizes: {
    "xx-small": 9,
    "x-small": 10,
    small: 13,
    medium: 16,
    large: 18,
    "x-large": 24,
    "xx-large": 32,
    "xxx-large": 48,
  },
};
const parent = { size: 14, lineHeight: 1.5 } as const;
const resolve = (style: string) =>
  resolveRichTextMetrics(parent, parseRichStyle(style), environment);

test("rich metric units and keywords agree with measured browser sizes", () => {
  for (const [source, size] of Object.entries({
    "12pt": 16,
    "150%": 21,
    "2em": 28,
    "1rem": 16,
    "1in": 96,
    "6pc": 96,
    "2.54cm": 96,
    "25.4mm": 96,
    "101.6q": 96,
    larger: 16.8,
    smaller: 14 / 1.2,
    small: 13,
    medium: 16,
    "xxx-large": 48,
  }))
    expect(resolve(`font-size:${source}`).size).toBeCloseTo(size, 8);
});

test("line-height keeps inherited multipliers distinct from computed percentages", () => {
  const relative = resolve("font-size:20px;line-height:1.5");
  const percent = resolve("font-size:20px;line-height:150%");
  expect(relative).toEqual({ size: 20, lineHeight: 1.5 });
  expect(percent).toEqual({ size: 20, lineHeight: { unit: "px", value: 30 } });
  expect(
    resolveRichTextMetrics(relative, parseRichStyle("font-size:10px"), environment).lineHeight,
  ).toBe(1.5);
  expect(
    resolveRichTextMetrics(percent, parseRichStyle("font-size:10px"), environment).lineHeight,
  ).toEqual({ unit: "px", value: 30 });
  expect(resolve("font-size:20px;line-height:2em").lineHeight).toEqual({ unit: "px", value: 40 });
});

test("metric cascade honors shorthand, priority, invalid declarations and origin defaults", () => {
  expect(resolve("font-size:18px!important;font:italic 12px/2 serif")).toEqual({
    size: 18,
    lineHeight: 2,
  });
  expect(resolve("font-size:20px;font-size:bogus").size).toBe(20);
  expect(resolve("font:12pt/150% serif")).toEqual({
    size: 16,
    lineHeight: { unit: "px", value: 24 },
  });
  const defaults = { size: 25.2, lineHeight: 1.5 } as const;
  const ua = { size: 28, lineHeight: 1.5 } as const;
  const cascade = (value: string) =>
    resolveRichTextMetrics(parent, parseRichStyle(`font-size:${value}`), environment, defaults, ua)
      .size;
  expect(cascade("inherit")).toBe(14);
  expect(cascade("initial")).toBe(16);
  expect(cascade("revert")).toBe(28);
  expect(cascade("revert-layer")).toBe(25.2);
});

test("unresolved metrics reject instead of painting a default size", () => {
  for (const style of [
    "font-size:var(--size)",
    "font-size:2ch",
    "font:caption",
    "line-height:calc(1em + 2px)",
  ])
    expect(() => resolve(style)).toThrow("Unresolved");
});
