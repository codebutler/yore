import { expect, test } from "bun:test";
import { RECIPE_DEFAULTS } from "../widget-defaults.ts";
import {
  fileDropActiveCss,
  lowerRecipeLayout,
  lowerRecipeRules,
  paintRecipeCss,
} from "./recipe-css.ts";

const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};
const set = (declarations: ReturnType<typeof lowerRecipeLayout>) =>
  declarations.filter(([, value]) => value !== undefined);

test("every recipe with typed defaults has a rule, and so does the bare field", () => {
  const css = paintRecipeCss();
  for (const recipe of Object.keys(RECIPE_DEFAULTS))
    expect(css).toContain(`[data-yore-recipe="${recipe}"]`);
  expect(rule(css, '[data-yore-recipe="bare-input"]')).toContain(
    "border:1px solid rgb(var(--c-accent) / 0.4);",
  );
  expect(rule(css, '[data-yore-recipe="taskbar-start"]')).toContain(
    "background-color:var(--bg-start);",
  );
  expect(rule(css, 'textarea[data-yore-recipe="input"]:where(:focus)')).toContain(
    "outline-offset:-1px;",
  );
  expect(rule(css, '[data-yore-recipe="select"]:where(:focus-within)')).toContain(
    "outline:1px solid",
  );
});

test("every layout mode lowers as the renderer's inline styles do", () => {
  expect(set(lowerRecipeLayout({ mode: "row" }))).toEqual([
    ["display", "flex"],
    ["flex-direction", "row"],
  ]);
  expect(set(lowerRecipeLayout({ mode: "column", inline: true }))).toEqual([
    ["display", "inline-flex"],
    ["flex-direction", "column"],
  ]);
  expect(set(lowerRecipeLayout({ mode: "grid" }))).toEqual([["display", "grid"]]);
  expect(set(lowerRecipeLayout({ mode: "flow" }))).toEqual([["display", "flow-root"]]);
  expect(set(lowerRecipeLayout({ mode: "stack" }))).toEqual([
    ["display", "block"],
    ["position", "relative"],
  ]);
  expect(set(lowerRecipeLayout({ mode: "block", inline: true }))).toEqual([
    ["display", "inline-block"],
  ]);
  expect(set(lowerRecipeLayout({ gap: 4 }))).toEqual([["gap", "4px"]]);
  expect(() => lowerRecipeLayout({ hidden: true })).toThrow("cannot lower layout.hidden");
});

test("states follow resolveWidgetStyle's order at one specificity", () => {
  const rules = lowerRecipeRules("select", {
    layout: {},
    paint: { states: { hover: { cursor: "pointer" }, focus: { cursor: "text" } } },
    disabled: { opacity: 0.5 },
    semanticSelected: { cursor: "copy" },
  });
  expect(rules).toEqual([
    '[data-yore-recipe="select"]:where(:hover:not(:disabled, [aria-disabled="true"])) { cursor:var(--cursor-pointer, pointer); }',
    '[data-yore-recipe="select"]:where(:disabled, [aria-disabled="true"]) { opacity:0.5; }',
    '[data-yore-recipe="select"]:where([aria-selected="true"]) { cursor:var(--cursor-copy, copy); }',
    '[data-yore-recipe="select"]:where(:focus-visible) { cursor:var(--cursor-text, text); }',
  ]);
  expect(() =>
    lowerRecipeRules("select", { layout: {}, paint: { states: { parentHover: {} } } }),
  ).toThrow("cannot lower paint.states.parentHover");
  expect(() => lowerRecipeRules("select", { layout: {}, paint: { menuCaret: "none" } })).toThrow(
    "cannot lower paint.menuCaret",
  );
});

test("a menu button's open menu holds it, as Skia's held state does", () => {
  const css = paintRecipeCss();
  expect(
    rule(
      css,
      '[data-yore-recipe="tool-button"]:where([aria-pressed="true"], [aria-haspopup="menu"][aria-expanded="true"])',
    ),
  ).toContain("background-color:rgb(var(--c-accent) / 0.22);");
});

test("the sticky, empty-state and icon-grid recipes lower from their typed values", () => {
  const css = paintRecipeCss();
  expect(rule(css, '[data-yore-recipe="paper-window"]')).toContain(
    "background-color:var(--sticky-paper, transparent);",
  );
  // The ruled lines are the paper's top layer, one per 1.5em line box,
  // starting 8px down and scrolling with the text.
  expect(rule(css, '[data-yore-recipe="ruled-note"]')).toContain(
    "background:repeating-linear-gradient(to bottom, transparent 0, transparent calc(1.5em - 1px), " +
      "var(--sticky-line-color, transparent) calc(1.5em - 1px), var(--sticky-line-color, transparent) 1.5em)" +
      " 0 8px repeat local, var(--sticky-paper, transparent);",
  );
  expect(rule(css, '[data-yore-recipe="empty-state"]')).toContain(
    "position:absolute; inset:0px 0px 0px 0px;",
  );
  expect(rule(css, '[data-yore-recipe="icon-grid"]')).toContain("background-size:10px 10px;");
  expect(
    rule(css, '[data-yore-recipe="icon-grid-tile"]:where([data-yore-file-drop-active])'),
  ).toContain("outline-offset:0px;");
  expect(fileDropActiveCss()).toBe(
    "[data-yore-file-drop-active] { outline:1px solid rgb(var(--c-accent) / 0.85); outline-offset:-1px; }",
  );
});
