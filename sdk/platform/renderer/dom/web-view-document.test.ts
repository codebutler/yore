import { expect, test } from "bun:test";
import {
  frameSource,
  sandboxTokens,
  withDesktopWebChrome,
  withNavigationReports,
} from "./web-view-document.ts";
import { NAVIGATION_REPORT, reportNavigation, reportedNavigation } from "./web-view-navigation.ts";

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

test("a link of any kind is reported and not followed", () => {
  const heard: Record<string, (event: unknown) => void> = {};
  const reports: unknown[] = [];
  reportNavigation(
    {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        heard[type] = listener;
      },
    } as unknown as Document,
    (navigation) => reports.push(navigation),
  );
  /** Whether a press in what matches `selector` is still the browser's. */
  const press = (selector: string, attributes: Record<string, string>) => {
    let followed = true;
    const link = {
      matches: (asked: string) => asked.split(", ").includes(selector),
      getAttribute: (name: string) => attributes[name] ?? null,
    };
    // Pressed in what a link holds, inside a shadow root: from outside, the
    // target is the root's host. The window may know an element as `matches`.
    const host = { matches: () => false };
    heard.click?.({
      target: host,
      composedPath: () => [{ matches: () => false }, link, {}, host, {}, { matches: link }],
      preventDefault: () => {
        followed = false;
      },
    });
    return followed;
  };
  expect(press("a[href]", { href: "/a" })).toBe(false);
  expect(press("area[href]", { href: "/b" })).toBe(false);
  expect(press("svg a", { "xlink:href": "/c" })).toBe(false);
  expect(press("svg a", {})).toBe(false);
  expect(press("math [*|href]", { href: "/d" })).toBe(false);
  expect(press("p", {})).toBe(true);
  expect(reports).toEqual(["/a", "/b", "/c", "/d"].map((href) => ({ type: "link", href })));
});

test("a link to a place in the page itself scrolls to it", () => {
  let press: ((event: unknown) => void) | undefined;
  const scrolled: unknown[] = [];
  const place = (top: number) => ({ getBoundingClientRect: () => ({ top }) });
  reportNavigation(
    {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === "click") press = listener;
      },
      getElementById: (id: string) => (id === "the end" ? place(300) : null),
      getElementsByName: (name: string) => (name === "old" ? [place(-40)] : []),
      defaultView: {
        scrollBy: (x: number, y: number) => scrolled.push(["by", x, y]),
        scrollTo: (x: number, y: number) => scrolled.push(["to", x, y]),
      },
    } as unknown as Document,
    () => {},
  );
  const click = (href: string, defaultPrevented = false) =>
    press?.({
      composedPath: () => [{ matches: () => true, getAttribute: () => href }],
      defaultPrevented,
      preventDefault: () => {},
    });
  for (const href of ["#the%20end", "#old", "#", "#nowhere", "#100%", "/a"]) click(href);
  // A button written as a link, which the page answers itself.
  click("#", true);
  expect(scrolled).toEqual([
    ["by", 0, 300],
    ["by", 0, -40],
    ["to", 0, 0],
  ]);
});
