import { expect, test } from "bun:test";
import { FANCY_TEXT_STYLES, renderFancyText } from "./fancy-text.ts";

test("FancyText platform contract keeps the 30 stable style recipes", () => {
  expect(FANCY_TEXT_STYLES).toHaveLength(30);
  expect(FANCY_TEXT_STYLES.map((style) => style.id)).toEqual(
    Array.from({ length: 30 }, (_, index) => index + 1),
  );
  expect(FANCY_TEXT_STYLES[0]).toEqual({ id: 1, family: "solid", name: "Solid Red" });
  expect(FANCY_TEXT_STYLES[29]).toEqual({ id: 30, family: "curved", name: "Button" });
});

test("FancyText platform contract rejects unknown styles without touching the DOM", () => {
  expect(renderFancyText("ignored", 999)).toBeNull();
});

test("FancyText markup is byte for byte what browser Page wrote, without a DOM", async () => {
  // fancy-text.browser.json: Chromium 153's `outerHTML` of every style from
  // the DOM implementation this module replaced, gradient and path ids
  // normalized (they are random).
  const browser = (await import("./fancy-text.browser.json")).default as Record<string, string>;
  const normalize = (markup: string) => markup.replace(/ft-[a-z]+-[0-9]*-?[a-z0-9]+/g, "ID");
  for (let id = 1; id <= 30; id++)
    expect(normalize(renderFancyText('Hi & <x> "q"', id)!.markup)).toBe(browser[id]);
  expect(normalize(renderFancyText("", 25)!.markup)).toBe(browser[0]);
});
