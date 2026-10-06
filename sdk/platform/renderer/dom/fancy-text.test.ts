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
