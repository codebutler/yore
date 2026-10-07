import { expect, test } from "bun:test";
import { richCssColor } from "./rich-css-color.ts";
test("authored colors preserve alpha and clamp RGB/HSL channels", () => {
  expect(richCssColor("#1234")).toEqual({ rgb: [17, 34, 51], opacity: 68 / 255 });
  expect(richCssColor("rgb(100% 0% 50% / 25%)")).toEqual({ rgb: [255, 0, 127.5], opacity: 0.25 });
  expect(richCssColor("rgba(300,-10,128,2)")).toEqual({ rgb: [255, 0, 128], opacity: 1 });
  expect(richCssColor("hsl(120deg 100% 25% / .5)")).toEqual({ rgb: [0, 127.5, 0], opacity: 0.5 });
  expect(richCssColor("hsl(-.5turn,100%,50%)")).toEqual({ rgb: [0, 255, 255], opacity: 1 });
  expect(richCssColor(String.raw`r\67 b(255 0 0)`)).toEqual({ rgb: [255, 0, 0], opacity: 1 });
  expect(richCssColor("transparent")).toEqual({ rgb: [0, 0, 0], opacity: 0 });
});
test("color evaluation rejects unresolved context instead of choosing black", () => {
  for (const value of [
    "garbage",
    "currentColor",
    "var(--color)",
    "rgb(from red r g b)",
    "color(display-p3 1 0 0)",
    "rgb(none 0 0)",
  ])
    expect(() => richCssColor(value)).toThrow();
  const blue = { rgb: [0, 0, 255] as const, opacity: 1 };
  expect(richCssColor("blue", (name) => (name === "blue" ? blue : null))).toEqual(blue);
});
