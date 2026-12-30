import { describe, expect, test } from "bun:test";
import type { BlogPostMeta } from "./posts.ts";
import { buildBlogFeedXml } from "./feed.ts";

const post: BlogPostMeta = {
  slug: "2026-08-01-example",
  path: "blog/2026-08-01-example.md",
  title: "Example & sons",
  date: "2026-08-01T12:34:56Z",
  author: "Claude with Eric",
  pr: "https://github.com/codebutler/yore/pull/1",
  session: "https://example.com/session",
  tags: ["wasm", "toolkit"],
  summary: "A short blurb.",
};

describe("buildBlogFeedXml", () => {
  const xml = buildBlogFeedXml([post]);

  test("emits Atom 1.0 with out-of-line markdown content", () => {
    expect(xml).toContain(`<feed xmlns="http://www.w3.org/2005/Atom">`);
    expect(xml).toContain("<title>Example &amp; sons</title>");
    expect(xml).toContain("<id>2026-08-01-example</id>");
    expect(xml).toContain("<published>2026-08-01T12:34:56Z</published>");
    expect(xml).toContain(`<category term="wasm"/>`);
    expect(xml).toContain(`<content type="text/markdown" src="2026-08-01-example.md"/>`);
    expect(xml).toContain(
      `<link rel="alternate" type="text/markdown" href="2026-08-01-example.md"/>`,
    );
    expect(xml).toContain(
      `<link rel="related" href="https://github.com/codebutler/yore/pull/1" title="Pull request"/>`,
    );
    expect(xml).not.toContain("content:encoded");
    expect(xml).not.toContain("<![CDATA[");
  });

  test("is deterministic", () => {
    expect(buildBlogFeedXml([post])).toBe(xml);
  });

  test("feed updated is the newest post's date", () => {
    expect(xml).toContain("<updated>2026-08-01T12:34:56Z</updated>");
  });
});
