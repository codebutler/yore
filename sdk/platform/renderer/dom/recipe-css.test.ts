import { expect, test } from "bun:test";
import { paintRecipeCss } from "./recipe-css.ts";

const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

test("the DOM recipe sheet is generated from the typed defaults", () => {
  const css = paintRecipeCss();
  expect(rule(css, '[data-yore-recipe="taskbar-start"]')).toContain("background:var(--bg-start);");
  expect(rule(css, 'textarea[data-yore-recipe="input"]:focus')).toContain("outline-offset:-1px;");
  expect(rule(css, '[data-yore-recipe="select"]:focus-within')).toContain("outline:1px solid");
});

test("every layout mode lowers as the renderer's inline styles do", async () => {
  const { lowerRecipeLayout } = await import("./recipe-css.ts");
  expect(lowerRecipeLayout({ mode: "row" })).toEqual([
    ["display", "flex"],
    ["flex-direction", "row"],
  ]);
  expect(lowerRecipeLayout({ mode: "column", inline: true })).toEqual([
    ["display", "inline-flex"],
    ["flex-direction", "column"],
  ]);
  expect(lowerRecipeLayout({ mode: "grid" })).toEqual([["display", "grid"]]);
  expect(lowerRecipeLayout({ mode: "contents" })).toEqual([["display", "contents"]]);
  expect(lowerRecipeLayout({ mode: "flow" })).toEqual([["display", "flow-root"]]);
  expect(lowerRecipeLayout({ mode: "stack" })).toEqual([
    ["display", "block"],
    ["position", "relative"],
  ]);
  expect(lowerRecipeLayout({ mode: "block", inline: true })).toEqual([["display", "inline-block"]]);
  expect(() => lowerRecipeLayout({ gap: 4 })).toThrow("cannot lower layout.gap");
});

test("every state a recipe declares gets a rule; an unmapped one throws", async () => {
  const { lowerRecipeRules } = await import("./recipe-css.ts");
  const rules = lowerRecipeRules("select", {
    layout: {},
    paint: { states: { hover: { cursor: "pointer" }, focus: { cursor: "text" } } },
    semanticSelected: { cursor: "copy" },
  });
  expect(rules).toEqual([
    '[data-yore-recipe="select"]:hover { cursor:var(--cursor-pointer, pointer); }',
    '[data-yore-recipe="select"]:focus-visible { cursor:var(--cursor-text, text); }',
    '[data-yore-recipe="select"][aria-selected="true"] { cursor:var(--cursor-copy, copy); }',
  ]);
  expect(() =>
    lowerRecipeRules("select", { layout: {}, paint: { states: { parentHover: {} } } }),
  ).toThrow("cannot lower paint.states.parentHover");
  expect(() => lowerRecipeRules("select", { layout: {}, paint: {}, disabledHover: {} })).toThrow(
    "cannot lower recipe.disabledHover",
  );
});
