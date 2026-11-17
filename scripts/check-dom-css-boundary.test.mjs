import { expect, test } from "bun:test";
import ts from "typescript-api";
import { cssViolations, DOM_BACKEND } from "./check-dom-css-boundary.mjs";

/** @param {string} text @param {string} path */
const check = (text, path = "apps/example/view.ts") =>
  cssViolations(path, ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));

test("rejects desktop styling mechanisms, including aliases and bracket access", () => {
  for (const text of [
    'element.style.color = "red";',
    'element["style"].setProperty("--accent", value);',
    'const style = element.style; style.setProperty("--accent", value);',
    'element.setAttribute("style", value);',
    'element.classList.toggle("selected", value);',
    'element.setAttribute("data-accent", value);',
    'new Box().w("calc(100% - 4px)");',
    'element.setAttribute("class", "selected");',
    "const sheet = new CSSStyleSheet(); sheet.replaceSync(rules);",
    "root.adoptedStyleSheets = [sheet];",
    'const sheet = document.createElement("style"); sheet.textContent = rules;',
    'root.querySelector(".selected");',
    'root["querySelector"](".selected");',
    "getComputedStyle(root).color;",
    "root.getBoundingClientRect();",
    "const styles = `.control { color: red; }`;",
    'const styles = `<div style="display:none">Hidden</div>`;',
    'const markup = `<div class="selected">Hidden</div>`;',
    'import "./view.css";',
    'import { styleRule as emit } from "../../sdk/platform/renderer/dom/style-rule.ts";',
  ])
    expect(check(text).length, text).toBeGreaterThan(0);
});

test("allows semantic toolkit composition and ignores comments", () => {
  expect(check("new Box().flexRow().gap(4).bg(accentColor()).w(percent(50));")).toEqual([]);
  expect(
    check('// element.style.color = "red";\n/* <style>.foo { color: red }</style> */'),
  ).toEqual([]);
});

test("vendor adapters retain their CSS/DOM for separate handling", () => {
  const styling = 'canvas.style.width = "100%"; canvas.classList.add("engine");';
  expect(check(styling, "sdk/platform/vendors/example.ts")).toEqual([]);
  expect(check(styling, "apps/example/view.ts").length).toBeGreaterThan(0);
});

test("rejects JSX style objects and styling classes", () => {
  for (const text of [
    'const view = <div style={{ color: "red" }} />;',
    'const view = <div className="selected" />;',
  ])
    expect(check(text, "apps/example/view.tsx").length).toBeGreaterThan(0);
});

test("backend owns stylesheet sources, and HTML entry points only load them", () => {
  expect(check("", "apps/example/view.css")).toHaveLength(1);
  expect(check(".foo { color: red; }", DOM_BACKEND + "styles/example.css")).toEqual([]);
  expect(
    check('<link rel="stylesheet" href="' + DOM_BACKEND + 'styles/fonts.css">', "index.html"),
  ).toEqual([]);
  for (const html of [
    '<link rel="stylesheet" href="css/other.css">',
    "<LINK HREF=css/other.css REL = stylesheet>",
    '<link href="css/other.css" rel="alternate stylesheet">',
    '<div class="selected"></div>',
    '<div style="display:none"></div>',
    "<style>body { margin: 0; }</style>",
    '<script>document.body.style.color = "red";</script>',
  ])
    expect(check(html, "index.html").length).toBeGreaterThan(0);
});

test("reviewed content exclusions never permit desktop styling operations", () => {
  expect(
    check('const document = "<style>p { color: red; }</style>";', "apps/surf/store.ts"),
  ).toEqual([]);
  expect(check('element.style.color = "red";', "apps/surf/store.ts").length).toBeGreaterThan(0);
  expect(
    check("root.adoptedStyleSheets = [sheet];", "apps/omnia/content.ts").length,
  ).toBeGreaterThan(0);
});
