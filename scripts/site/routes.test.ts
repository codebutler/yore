import { describe, expect, test } from "bun:test";
import {
  basePathOf,
  blogMonthPath,
  blogTagPath,
  helpValueToPath,
  pathToOutputFile,
  pullRequestUrl,
  rewriteBlogHref,
  rewriteHelpHref,
  toAbsoluteUrl,
  withBasePath,
} from "./routes.ts";

describe("routes", () => {
  test.each([
    ["welcome", "/docs/"],
    ["app-index", "/docs/apps/"],
    ["scripting-ref", "/docs/scripting/"],
    ["app:calc", "/docs/apps/calc/"],
    ["doc:README.md", "/docs/guides/overview/"],
    ["doc:docs/terminal.md", "/docs/guides/terminal/"],
    ["wren", "/docs/wren/"],
    ["wren:guide:syntax", "/docs/wren/guide/syntax/"],
    ["wren:core:List", "/docs/wren/core/List/"],
    ["ref", "/docs/reference/"],
    ["ref:system/files", "/docs/reference/system/files/"],
    ["ref:std/signal:Signal", "/docs/reference/std/signal/Signal/"],
  ])("%s is at %s", (value, path) => {
    expect(helpValueToPath(value)).toBe(path);
  });

  test("tags that differ only in spelling share an address", () => {
    expect(blogTagPath("Mac OS")).toBe("/blog/tags/mac-os/");
    expect(blogTagPath("mac-os")).toBe("/blog/tags/mac-os/");
    expect(blogTagPath("C++")).toBe("/blog/tags/c/");
  });

  test("months", () => {
    expect(blogMonthPath("2026-12")).toBe("/blog/2026/12/");
  });

  test("a route is a folder with an index", () => {
    expect(pathToOutputFile("/")).toBe("index.html");
    expect(pathToOutputFile("/docs/apps/calc/")).toBe("docs/apps/calc/index.html");
  });

  test("the base path comes from the site's address", () => {
    expect(basePathOf("https://docs.yore.computer")).toBe("");
    expect(basePathOf("https://codebutler.github.io/yore")).toBe("/yore");
    expect(basePathOf("https://codebutler.github.io/yore/")).toBe("/yore");
    expect(withBasePath("", "/docs/")).toBe("/docs/");
    expect(withBasePath("/yore", "/docs/")).toBe("/yore/docs/");
    expect(toAbsoluteUrl("https://codebutler.github.io/yore/", "/docs/")).toBe(
      "https://codebutler.github.io/yore/docs/",
    );
  });
});

describe("pull requests", () => {
  test.each([
    ["3178", "https://github.com/codebutler/yore/pull/3178"],
    ["#3178", "https://github.com/codebutler/yore/pull/3178"],
    ["https://github.com/codebutler/pc/pull/802", "https://github.com/codebutler/pc/pull/802"],
  ])("%s links to %s", (pr, url) => {
    expect(pullRequestUrl(pr)).toBe(url);
  });

  test.each([[undefined], [""], ["TBD"], ["https://github.com/codebutler/yore/pull/TBD"]])(
    "%p is no pull request",
    (pr) => {
      expect(pullRequestUrl(pr)).toBeUndefined();
    },
  );
});

const DOCS = new Set(["README.md", "docs/cross-app-scripting.md"]);

describe.each([
  ["at a root", ""],
  ["under /yore", "/yore"],
])("links in Help %s", (_name, base) => {
  const rewrite = (href: string): string => rewriteHelpHref(href, base, DOCS);

  test("topics become pages, with their anchors", () => {
    expect(rewrite("help://app:calc")).toBe(`${base}/docs/apps/calc/`);
    expect(rewrite("help://ref:system/files#read")).toBe(
      `${base}/docs/reference/system/files/#read`,
    );
    expect(rewrite("docs/cross-app-scripting.md#4-architecture")).toBe(
      `${base}/docs/guides/cross-app-scripting/#4-architecture`,
    );
  });

  test("files that have no page lead to the source", () => {
    expect(rewrite("../sdk/system/files.ts")).toBe(
      "https://github.com/codebutler/yore/blob/main/sdk/system/files.ts",
    );
  });

  test("anchors and other sites are left alone", () => {
    expect(rewrite("#see-also")).toBe("#see-also");
    expect(rewrite("https://wren.io/")).toBe("https://wren.io/");
  });
});

describe.each([
  ["at a root", ""],
  ["under /yore", "/yore"],
])("links in a post %s", (_name, base) => {
  const shot = ".screenshots/claude/x/menu.png";
  const rewrite = (href: string): string =>
    rewriteBlogHref(
      href,
      base,
      new Set(["2026-07-08-resurrecting-macintalk"]),
      DOCS,
      new Map([[shot, "/assets/screenshots/x/menu.png"]]),
    );

  test.each([
    ["assets/a-post/shot.png", "/blog/assets/a-post/shot.png"],
    ["./assets/a-post/shot.png", "/blog/assets/a-post/shot.png"],
    ["./2026-07-08-resurrecting-macintalk.md#why", "/blog/2026-07-08-resurrecting-macintalk/#why"],
    ["../docs/cross-app-scripting.md", "/docs/guides/cross-app-scripting/"],
    [`../${shot}`, "/assets/screenshots/x/menu.png"],
  ])("%s", (href, path) => {
    expect(rewrite(href)).toBe(base + path);
  });

  test("the rest of the repository leads to the source, the emoji page to Yore", () => {
    expect(rewrite("../vendor/ghostty/README.md")).toBe(
      "https://github.com/codebutler/yore/blob/main/vendor/ghostty/README.md",
    );
    expect(rewrite("../emoji.html")).toBe("https://yore.computer/emoji.html");
  });
});
