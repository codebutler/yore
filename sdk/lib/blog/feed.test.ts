import { describe, expect, test } from "bun:test";
import type { BlogPostMeta } from "./posts.ts";
import { buildBlogFeedXml } from "./feed.ts";
import { parseRssFeed } from "../../../js/beacon/rss.ts";

const post: BlogPostMeta = {
  slug: "2026-08-01-example",
  path: "blog/2026-08-01-example.md",
  title: "Example & sons",
  date: "2026-08-01T12:34:56Z",
  author: "Claude with Eric",
  pr: "https://github.com/codebutler/pc/pull/1",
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
      `<link rel="related" href="https://github.com/codebutler/pc/pull/1" title="Pull request"/>`,
    );
    expect(xml).not.toContain("content:encoded");
    expect(xml).not.toContain("<![CDATA[");
  });

  test("round-trips metadata through Beacon's parser; body stays out of line", () => {
    const feed = parseRssFeed(xml, "blog/feed.xml");
    expect(feed.title).toBe("Development Blog");
    expect(feed.items.length).toBe(1);
    const item = feed.items[0];
    expect(item.id).toBe("rss:blog/feed.xml#2026-08-01-example");
    expect(item.title).toBe("Example & sons");
    expect(item.ts).toBe(Date.parse("2026-08-01T12:34:56Z"));
    expect(item.contentSrc).toBe("2026-08-01-example.md");
    expect(item.contentType).toBe("text/markdown");
    expect(item.creator).toBe("Claude with Eric");
    expect(item.categories).toEqual(["wasm", "toolkit"]);
    expect(item.body).toBe("A short blurb.");
  });

  test("is deterministic", () => {
    expect(buildBlogFeedXml([post])).toBe(xml);
  });

  test("feed updated is the newest post's date", () => {
    expect(xml).toContain("<updated>2026-08-01T12:34:56Z</updated>");
  });
});
