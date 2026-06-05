import { test, expect } from "bun:test";
import { escapeHtml, isHtmlPath, wrapMarkdownDoc } from "./markdown.ts";

test("escapeHtml escapes the five HTML-significant characters", () => {
  expect(escapeHtml(`<a href="x" id='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; id=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  expect(escapeHtml("plain")).toBe("plain");
});

test("isHtmlPath matches .html/.htm only (case-insensitive)", () => {
  expect(isHtmlPath("/Home/a.html")).toBe(true);
  expect(isHtmlPath("/Home/a.HTM")).toBe(true);
  expect(isHtmlPath("/Home/a.md")).toBe(false);
  expect(isHtmlPath("/Home/a.txt")).toBe(false);
  expect(isHtmlPath(null)).toBe(false);
  expect(isHtmlPath(undefined)).toBe(false);
});

test("wrapMarkdownDoc inlines the resolved token block into :root and embeds the body", () => {
  const doc = wrapMarkdownDoc("<h1>Hi</h1>", "--c-fg: 20 40 90; --c-accent: 80 120 200; --bg-window: #f2f6fa");
  expect(doc).toContain("<!doctype html>");
  // concrete token values inlined into the iframe's own :root (no css/tokens.css link)
  expect(doc).toContain(":root { --c-fg: 20 40 90; --c-accent: 80 120 200; --bg-window: #f2f6fa }");
  expect(doc).not.toContain("css/tokens.css");
  // body CSS still references the vars, so the preview flips with the theme
  expect(doc).toContain("color: rgb(var(--c-fg))");
  expect(doc).toContain("<body>\n<h1>Hi</h1>\n</body>");
});
