import { expect, test } from "bun:test";
import {
  frameSource,
  sandboxTokens,
  withDesktopWebChrome,
  withNavigationReports,
} from "./web-view-document.ts";
import { NAVIGATION_REPORT, reportedNavigation } from "./web-view-navigation.ts";

test("desktop chrome keeps authored HTML and embeds the renderer scrollbar face", () => {
  const html = "<html><head><title>Preview</title></head><body><p>Page</p></body></html>";
  const out = withDesktopWebChrome(html);
  expect(out).toContain(
    '<head><link rel="stylesheet" href="sdk/platform/renderer/dom/styles/theme-colors.css">',
  );
  expect(out).toContain("::-webkit-scrollbar");
  expect(out).toContain("<title>Preview</title></head><body><p>Page</p>");
  expect(withDesktopWebChrome("<p>Fragment</p>")).toMatch(/^<head>/);
});

test("no page has scripts and the desktop's origin, a window or the desktop's own page", () => {
  const maybe = [undefined, false, true];
  const every = [
    undefined,
    ...maybe.flatMap((scripts) =>
      maybe.flatMap((sameOrigin) => maybe.map((forms) => ({ scripts, sameOrigin, forms }))),
    ),
  ];
  for (const sandbox of every) {
    const tokens = sandboxTokens(sandbox as Parameters<typeof sandboxTokens>[0]).split(" ");
    expect(tokens.includes("allow-scripts") && tokens.includes("allow-same-origin")).toBe(false);
    for (const token of tokens)
      expect(["", "allow-scripts", "allow-same-origin", "allow-forms"]).toContain(token);
  }
  expect(sandboxTokens(undefined)).toBe("allow-scripts allow-forms");
  expect(sandboxTokens({})).toBe("");
  expect(sandboxTokens({ sameOrigin: true, forms: true })).toBe("allow-same-origin allow-forms");
  expect(sandboxTokens({ scripts: true, sameOrigin: true })).toBe("allow-scripts");
});

test("a script is no address", () => {
  const base = "https://desktop.example/";
  for (const source of ["javascript:1", " JavaScript:1", "java\nscript:1"])
    expect(frameSource(source, base)).toBeNull();
  for (const source of ["/player.html", "https://example.com/", "blob:https://desktop.example/1"])
    expect(frameSource(source, base)).toBe(source);
});

test("a page's report script comes first, after its doctype", () => {
  const out = withNavigationReports("<!DOCTYPE html><html><body>x</body></html>");
  expect(out).toStartWith("<!DOCTYPE html><script>");
  expect(out).toEndWith("</script><html><body>x</body></html>");
});

test("only a well-formed report is a navigation", () => {
  const said = (value: unknown) => reportedNavigation({ [NAVIGATION_REPORT]: value });
  expect(said({ type: "link", href: "/a" })).toEqual({ type: "link", href: "/a" });
  const form = { type: "form", verb: "POST", fields: { a: "1", b: 2 }, action: "/send" };
  expect(said(form)).toEqual({ type: "form", verb: "POST", fields: { a: "1" }, action: "/send" });
  for (const bad of [
    null,
    1,
    {},
    { type: "link" },
    { ...form, verb: "PUT" },
    { ...form, fields: null },
  ])
    expect(said(bad)).toBeNull();
  for (const message of [null, "x", { type: "link", href: "/a" }])
    expect(reportedNavigation(message)).toBeNull();
});
