import { expect, test } from "bun:test";
import { richTextOptions } from "./rich-text-recipes.ts";

test("word-processor recipe preserves Page's link and clipart policy", () => {
  const options = richTextOptions(
    "word-processor",
    (href) => href.startsWith("yore://") || href.startsWith("page:"),
  );
  const policy = options.policy;

  expect(policy.allowUrl?.("href", " https://example.com ")).toBe(true);
  expect(policy.allowUrl?.("href", "yore://Home/Documents")).toBe(true);
  expect(policy.allowUrl?.("href", "data:text/html,bad")).toBe(false);
  expect(policy.allowUrl?.("src", "javascript:alert(1)")).toBe(false);

  expect(
    policy.dropElement?.("IMG", (name) =>
      name === "src" ? "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" : null,
    ),
  ).toBe(false);
  expect(
    policy.dropElement?.("IMG", (name) =>
      name === "src" ? "https://example.com/tracker.png" : null,
    ),
  ).toBe(true);
});

test("word-processor recipe recognizes the existing Page embed markers", () => {
  const options = richTextOptions("word-processor", () => false);

  expect(options.embeds).toEqual([
    { selector: "svg.fancytext", kind: "fancytext" },
    { selector: "img.clipart", kind: "clipart" },
    { selector: "img.picture", kind: "picture" },
  ]);
});
