import { describe, expect, test } from "bun:test";
import { absolutizeItemHtml, looksLikeFeedUrl, parseRssFeed } from "./rss.ts";

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Development Blog</title>
    <link>https://example.com/</link>
    <description>Stories.</description>
    <item>
      <title>First &amp; foremost</title>
      <link>2026-08-01-first.md</link>
      <guid isPermaLink="false">2026-08-01-first</guid>
      <pubDate>Sat, 01 Aug 2026 12:00:00 GMT</pubDate>
      <category>wasm</category>
      <description>A summary.</description>
      <content:encoded><![CDATA[<h1>First</h1><p>a ]]]]><![CDATA[> b</p>]]></content:encoded>
    </item>
    <item>
      <title>Second</title>
      <description>&lt;p&gt;Encoded body&lt;/p&gt;</description>
    </item>
  </channel>
</rss>`;

describe("parseRssFeed", () => {
  test("parses channel title + items with CDATA content and guid ids", () => {
    const feed = parseRssFeed(FEED, "blog/feed.xml");
    expect(feed.title).toBe("Development Blog");
    expect(feed.items.length).toBe(2);
    const [a, b] = feed.items;
    expect(a.id).toBe("rss:blog/feed.xml#2026-08-01-first");
    expect(a.author).toBe("blog/feed.xml");
    expect(a.title).toBe("First & foremost");
    expect(a.ts).toBe(Date.parse("2026-08-01T12:00:00Z"));
    // Split CDATA sections reassemble (a literal "]]>" travels intact).
    expect(a.body).toBe("<h1>First</h1><p>a ]]> b</p>");
    expect(a.format).toBe("html");
    // Missing guid falls back through link/title; entity-encoded description.
    expect(b.body).toBe("<p>Encoded body</p>");
    expect(b.ts).toBe(0);
  });

  test("tolerates junk / empty documents", () => {
    expect(parseRssFeed("", "u").items).toEqual([]);
    expect(parseRssFeed("<html>not a feed</html>", "u").items).toEqual([]);
  });
});

describe("absolutizeItemHtml", () => {
  const resolve = (rel: string) => `https://host/blog/${rel}`;
  test("rewrites relative src/href, leaves schemes/anchors alone", () => {
    const html =
      `<img src="shot.png"><a href="post.md">x</a>` +
      `<a href="https://ex.com">y</a><a href="#top">z</a><img src="data:image/png;base64,AA">`;
    const out = absolutizeItemHtml(html, resolve);
    expect(out).toContain(`src="https://host/blog/shot.png"`);
    expect(out).toContain(`href="https://host/blog/post.md"`);
    expect(out).toContain(`href="https://ex.com"`);
    expect(out).toContain(`href="#top"`);
    expect(out).toContain(`src="data:image/png;base64,AA"`);
  });
});

describe("looksLikeFeedUrl", () => {
  test("URLs and xml paths yes; pubkeys and prose no", () => {
    expect(looksLikeFeedUrl("https://example.com/feed")).toBe(true);
    expect(looksLikeFeedUrl("blog/feed.xml")).toBe(true);
    expect(looksLikeFeedUrl("a".repeat(64))).toBe(false);
    expect(looksLikeFeedUrl("hello world")).toBe(false);
    expect(looksLikeFeedUrl("")).toBe(false);
  });
});
