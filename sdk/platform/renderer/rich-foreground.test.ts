import { expect, test } from "bun:test";
import { resolveRichForeground, type RichForegroundEnvironment } from "./rich-foreground.ts";
import { richCssColor } from "./rich-css-color.ts";
import { richTextColorAttribute, richTextColorValue } from "./rich-text-color-value.ts";
import type { ThemeColor } from "./types.ts";
const parent: ThemeColor = { token: "foreground", opacity: 1 };
const host: RichForegroundEnvironment = {
  initial: { rgb: [0, 0, 0], opacity: 1 },
  link: { rgb: [0, 0, 238], opacity: 1 },
  mark: { rgb: [0, 0, 0], opacity: 1 },
  css: richCssColor,
};
const resolve = (tagName: string, attributes: Record<string, string> = {}, inherited = parent) =>
  resolveRichForeground(
    inherited,
    { namespace: "http://www.w3.org/1999/xhtml", tagName, attributes },
    host,
  );
test("foreground retains semantic inheritance and Page profile defaults", () => {
  expect(resolve("SPAN")).toEqual(parent);
  expect(resolve("A", { href: "#x" })).toEqual({ token: "accent", opacity: 1 });
  expect(resolve("BLOCKQUOTE")).toEqual({ token: "foreground", opacity: 0.7 });
  expect(
    resolve("SPAN", { style: "color:currentColor" }, { token: "accent", opacity: 0.5 }),
  ).toEqual({ token: "accent", opacity: 0.5 });
  expect(resolve("A", { href: "#x", style: "color:revert" })).toEqual(host.link);
  expect(resolve("A", { href: "#x", style: "color:revert-layer" })).toEqual({
    token: "accent",
    opacity: 1,
  });
  expect(resolve("FONT", { color: "#ff00cc" })).toEqual({ rgb: [255, 0, 204], opacity: 1 });
  expect(resolve("FONT", { color: "#ff00cc", style: "all:revert" })).toEqual(parent);
});
test("semantic color realization replaces color priority but respects all priority", () => {
  const theme = { token: "accent", opacity: 0.4 } as const;
  const attributes = {
    [richTextColorAttribute]: richTextColorValue(theme),
    style: "color:#00ff00!important",
  };
  expect(resolve("SPAN", attributes)).toEqual(theme);
  expect(resolve("SPAN", { ...attributes, style: "color:#00ff00;all:initial" })).toEqual(
    host.initial,
  );
  expect(resolve("SPAN", { ...attributes, style: "all:initial;color:#00ff00" })).toEqual(theme);
  expect(resolve("SPAN", { ...attributes, style: "all:initial!important;color:#00ff00" })).toEqual(
    host.initial,
  );
  expect(
    resolve("SPAN", { [richTextColorAttribute]: richTextColorValue({ token: "inherit" }) }),
  ).toEqual(parent);
  expect(() => resolve("SPAN", { style: "color:var(--custom)" })).toThrow("Unresolved");
  expect(() => resolve("SPAN", { ...attributes, style: "--c-accent:0 0 0" })).toThrow("unresolved");
});
test("an H1 takes the base sheet's dark-mode accent and inherits in light mode", () => {
  const dark = { token: "accent", opacity: 0.35 } as const;
  expect(resolve("H1")).toEqual({ light: parent, dark });
  const fixed = { rgb: [10, 60, 180], opacity: 1 } as const;
  expect(resolve("H1", {}, fixed)).toEqual({ light: fixed, dark });
  // An authored colour beats the sheet in both modes.
  expect(resolve("H1", { style: "color:#ff00cc" })).toEqual({ rgb: [255, 0, 204], opacity: 1 });
  expect(resolve("H3")).toEqual(parent);
});
