import { expect, test } from "bun:test";
import { FANCY_TEXT_STYLES, renderFancyText } from "./fancy-text.ts";

test("FancyText scene writer keeps the 30 stable style recipes", () => {
  expect(FANCY_TEXT_STYLES).toHaveLength(30);
  expect(FANCY_TEXT_STYLES.map((style) => style.id)).toEqual(
    Array.from({ length: 30 }, (_, index) => index + 1),
  );
  expect(FANCY_TEXT_STYLES[0]).toEqual({ id: 1, family: "solid", name: "Solid Red" });
  expect(FANCY_TEXT_STYLES[29]).toEqual({ id: 30, family: "curved", name: "Button" });
});

test("FancyText scene writer rejects unknown styles without touching the DOM", () => {
  expect(renderFancyText("ignored", 999)).toBeNull();
});

test("every FancyText recipe serializes headless with editable metadata", () => {
  for (const style of FANCY_TEXT_STYLES) {
    const result = renderFancyText("A<&\"'B", style.id)!;
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.markup).toContain(`data-style="${style.id}"`);
    expect(result.markup).toContain('data-text="A&lt;&amp;&quot;&#39;B"');
    expect(result.markup).toContain(">A&lt;&amp;&quot;&#39;B<");
    expect(result.markup).not.toContain(">A<&");
  }
});

test("gradient, shadow, extrusion and curve recipes retain their scene features", () => {
  expect(renderFancyText("", 1)!.markup).toContain('data-text="FancyText"');
  expect(renderFancyText("Test", 7)!.markup).toContain("<linearGradient");
  expect(renderFancyText("Test", 11)!.markup).toContain("<radialGradient");
  expect(renderFancyText("Test", 13)!.markup).toContain('opacity="0.45"');
  expect(renderFancyText("Test", 17)!.markup).toContain("<linearGradient");
  expect(renderFancyText("Test", 24)!.markup.match(/<text /g)).toHaveLength(13);
  for (let id = 25; id <= 30; id++) {
    expect(renderFancyText("Test", id)!.markup).toContain("<textPath");
  }
  const a = renderFancyText("Test", 7)!.markup.match(/id="([^"]+)"/)![1];
  const b = renderFancyText("Test", 7)!.markup.match(/id="([^"]+)"/)![1];
  expect(a).not.toBe(b);
});
