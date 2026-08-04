import { describe, expect, test } from "bun:test";
import type { BlogPostMeta } from "./posts.ts";
import { buildBlogFeedXml, metaHeaderHtml, rfc822FromIso, styleBodyHtml } from "./feed.ts";
import { parseRssFeed } from "../beacon/rss.ts";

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

const render = (md: string) => `<md>${md}</md>`;

describe("rfc822FromIso", () => {
  test("formats UTC instants; empty on junk", () => {
    expect(rfc822FromIso("2026-08-01T12:34:56Z")).toBe("Sat, 01 Aug 2026 12:34:56 GMT");
    expect(rfc822FromIso("nope")).toBe("");
  });
});

describe("buildBlogFeedXml", () => {
  const xml = buildBlogFeedXml([post], new Map([[post.slug, "Hello **world**"]]), render);

  test("escapes XML text fields and carries full content in CDATA", () => {
    expect(xml).toContain("<title>Example &amp; sons</title>");
    expect(xml).toContain(`<guid isPermaLink="false">2026-08-01-example</guid>`);
    expect(xml).toContain("<pubDate>Sat, 01 Aug 2026 12:34:56 GMT</pubDate>");
    expect(xml).toContain("<category>wasm</category>");
    // Body was prefixed with the frontmatter title as an H1.
    expect(xml).toContain("# Example & sons");
  });

  test("round-trips through Beacon's parser", () => {
    const feed = parseRssFeed(xml, "blog/feed.xml");
    expect(feed.title).toBe("Development Blog");
    expect(feed.items.length).toBe(1);
    const item = feed.items[0];
    expect(item.id).toBe("rss:blog/feed.xml#2026-08-01-example");
    expect(item.title).toBe("Example & sons");
    expect(item.ts).toBe(Date.parse("2026-08-01T12:34:56Z"));
    expect(item.body).toContain("Hello **world**");
    expect(item.body).toContain("Pull request");
  });

  test("is deterministic", () => {
    expect(buildBlogFeedXml([post], new Map([[post.slug, "Hello **world**"]]), render)).toBe(xml);
  });
});

describe("metaHeaderHtml / styleBodyHtml", () => {
  test("meta header carries date, author, links, and tag pills inline-styled", () => {
    const html = metaHeaderHtml(post);
    expect(html).toContain(`<time datetime="2026-08-01T12:34:56Z">2026-08-01</time>`);
    expect(html).toContain("Claude with Eric");
    expect(html).toContain("Pull request");
    expect(html).toContain("Session");
    expect(html).toContain(">wasm</span>");
    expect(html).not.toContain("class=");
  });

  test("images get inline figure sizing", () => {
    expect(styleBodyHtml(`<img src="a.png">`)).toContain(`<img style="max-width:100%`);
  });
});
