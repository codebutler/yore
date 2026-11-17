import { required as requireFixture } from "../../std/testing/required.ts";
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
    const result = requireFixture(
      renderFancyText("A<&\"'B", style.id),
      'fancy-text.test.ts:19: expected renderFancyText("A<&\\"\'B", style.id)',
    );
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.markup).toContain(`data-style="${String(style.id)}"`);
    expect(result.markup).toContain('data-text="A&lt;&amp;&quot;&#39;B"');
    expect(result.markup).toContain(">A&lt;&amp;&quot;&#39;B<");
    expect(result.markup).not.toContain(">A<&");
  }
});

test("gradient, shadow, extrusion and curve recipes retain their scene features", () => {
  expect(
    requireFixture(renderFancyText("", 1), 'fancy-text.test.ts:30: expected renderFancyText("", 1)')
      .markup,
  ).toContain('data-text="FancyText"');
  expect(
    requireFixture(
      renderFancyText("Test", 7),
      'fancy-text.test.ts:31: expected renderFancyText("Test", 7)',
    ).markup,
  ).toContain("<linearGradient");
  expect(
    requireFixture(
      renderFancyText("Test", 11),
      'fancy-text.test.ts:32: expected renderFancyText("Test", 11)',
    ).markup,
  ).toContain("<radialGradient");
  expect(
    requireFixture(
      renderFancyText("Test", 13),
      'fancy-text.test.ts:33: expected renderFancyText("Test", 13)',
    ).markup,
  ).toContain('opacity="0.45"');
  expect(
    requireFixture(
      renderFancyText("Test", 17),
      'fancy-text.test.ts:34: expected renderFancyText("Test", 17)',
    ).markup,
  ).toContain("<linearGradient");
  expect(
    requireFixture(
      renderFancyText("Test", 24),
      'fancy-text.test.ts:35: expected renderFancyText("Test", 24)',
    ).markup.match(/<text /g),
  ).toHaveLength(13);
  for (let id = 25; id <= 30; id++) {
    expect(
      requireFixture(
        renderFancyText("Test", id),
        'fancy-text.test.ts:37: expected renderFancyText("Test", id)',
      ).markup,
    ).toContain("<textPath");
  }
  const a = requireFixture(
    requireFixture(
      renderFancyText("Test", 7),
      'fancy-text.test.ts:39: expected renderFancyText("Test", 7)',
    ).markup.match(/id="([^"]+)"/),
    'fancy-text.test.ts:39: expected renderFancyText("Test", 7)!.markup.match(/id="([^"]+)"/)',
  )[1];
  const b = requireFixture(
    requireFixture(
      renderFancyText("Test", 7),
      'fancy-text.test.ts:40: expected renderFancyText("Test", 7)',
    ).markup.match(/id="([^"]+)"/),
    'fancy-text.test.ts:40: expected renderFancyText("Test", 7)!.markup.match(/id="([^"]+)"/)',
  )[1];
  expect(a).not.toBe(b);
});
