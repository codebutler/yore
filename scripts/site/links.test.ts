import { expect, test } from "bun:test";
import { brokenLinks } from "./links.ts";

const check = (html: string, base = "/yore"): string[] =>
  brokenLinks(
    new Map([
      ["/", html],
      ["/docs/", '<h2 id="keys">Keys</h2>'],
      ["/docs/a%26b/", ""],
    ]),
    base,
    (path) => path === "/assets/site.css",
  ).map((link) => link.target);

test("pages, files, anchors and other sites resolve", () => {
  expect(
    check(
      '<a href="/yore/"></a><a href="/yore/docs/#keys"></a><a href="/yore/docs/a%26b/"></a>' +
        '<link href="/yore/assets/site.css?v=1"><a href="https://wren.io/x"></a><a href="mailto:a@b"></a>',
    ),
  ).toEqual([]);
});

test("a missing page, anchor or base path is reported", () => {
  expect(
    check(
      '<a href="/yore/nope/"></a><a href="/yore/docs/#nope"></a><a href="#here"></a>' +
        '<img src="/assets/site.css"><source srcset="/yore/assets/missing.png">',
    ),
  ).toEqual([
    "/yore/nope/",
    "/yore/docs/#nope",
    "#here",
    "/assets/site.css",
    "/yore/assets/missing.png",
  ]);
});
