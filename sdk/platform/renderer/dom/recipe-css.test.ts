import { expect, test } from "bun:test";
import { paintRecipeCss } from "./recipe-css.ts";

const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

test("the DOM recipe sheet is generated from the typed defaults", () => {
  const css = paintRecipeCss();
  expect(rule(css, '[data-yore-recipe="lcd-device-shell"]')).toContain("border-radius:50% / 22%;");
  // An opaque stop is written without alpha, which Chrome blends like hex.
  expect(rule(css, '[data-yore-recipe="lcd-glow"]')).toContain(
    "light-dark(rgb(200 215 168), rgb(170 194 138)) 0%",
  );
  // A hover that names a colour also clears the layers under it.
  expect(rule(css, '[data-yore-recipe="lcd-button"]:hover:not(:disabled)')).toContain(
    "background:rgb(var(--c-accent) / 0.1);",
  );
  expect(rule(css, '[data-yore-recipe="taskbar-start"]')).toContain("background:var(--bg-start);");
  expect(rule(css, 'textarea[data-yore-recipe="input"]:focus')).toContain("outline-offset:-1px;");
  expect(rule(css, '[data-yore-recipe="select"]:focus-within')).toContain("outline:1px solid");
});
