import { fixturePromise } from "../../../sdk/std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import {
  absolutizeItemHtml,
  entryMetaMarkdown,
  fetchRssFeed,
  looksLikeFeedUrl,
  parseRssFeed,
} from "./rss.ts";
import type { BlogPostMeta } from "../../../sdk/lib/blog/posts.ts";
import { buildBlogFeedXml } from "../../../sdk/lib/blog/feed.ts";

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

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Development Blog</title>
  <id>https://yore.computer/blog/feed.xml</id>
  <entry>
    <title>Example &amp; sons</title>
    <id>2026-08-01-example</id>
    <link rel="alternate" type="text/markdown" href="2026-08-01-example.md"/>
    <published>2026-08-01T12:34:56Z</published>
    <author><name>Claude with Eric</name></author>
    <category term="wasm"/>
    <summary>A short blurb.</summary>
    <link rel="related" href="https://github.com/codebutler/pc/pull/1" title="Pull request"/>
    <content type="text/markdown" src="2026-08-01-example.md"/>
  </entry>
</feed>`;

describe("parseRssFeed Atom", () => {
  test("reads content@src, author, categories; leaves body as summary", () => {
    const feed = parseRssFeed(ATOM, "blog/feed.xml");
    expect(feed.title).toBe("Development Blog");
    expect(feed.items.length).toBe(1);
    const item = feed.items[0];
    expect(item.id).toBe("rss:blog/feed.xml#2026-08-01-example");
    expect(item.contentSrc).toBe("2026-08-01-example.md");
    expect(item.contentType).toBe("text/markdown");
    expect(item.creator).toBe("Claude with Eric");
    expect(item.categories).toEqual(["wasm"]);
    expect(item.body).toBe("A short blurb.");
    expect(item.related?.[0]?.title).toBe("Pull request");
  });
});

describe("entryMetaMarkdown", () => {
  test("carries date, author, links and tags as Markdown", () => {
    const html = entryMetaMarkdown({
      id: "rss:blog/feed.xml#2026-08-01-example",
      author: "blog/feed.xml",
      ts: Date.parse("2026-08-01T12:34:56Z"),
      title: "Example",
      body: "",
      format: "html",
      guid: "2026-08-01-example",
      creator: "Claude with Eric",
      categories: ["wasm"],
      related: [{ href: "https://github.com/codebutler/pc/pull/1", title: "Pull request" }],
    });
    expect(html).toContain("2026-08-01");
    expect(html).toContain("Claude with Eric");
    expect(html).toContain("Pull request");
    expect(html).toContain("[Pull request](<https://github.com/codebutler/pc/pull/1>)");
    expect(html).toContain("\n\nwasm");
    expect(html).not.toContain("style=");
  });
});

describe("fetchRssFeed", () => {
  test("dereferences Atom content@src as Markdown with its resource base", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      return fixturePromise(() => {
        const u = input instanceof Request ? input.url : String(input);
        if (u.includes("feed.xml")) return new Response(ATOM, { status: 200 });
        if (u.includes("2026-08-01-example.md")) {
          return new Response("---\ntitle: Example\n---\n\nHello **world**\n", { status: 200 });
        }
        return new Response("missing", { status: 404 });
      });
    }) as typeof fetch;
    try {
      const feed = await fetchRssFeed("blog/feed.xml");
      const item = feed.items[0];
      expect(item.body).toContain("Hello **world**");
      expect(item.format).toBe("md");
      // A relative feed resolves against the site root this module is served
      // from (file:// here), never a page that a host may not have.
      expect(item.baseUrl).toBe(
        new URL("../../../blog/2026-08-01-example.md", new URL("./rss.ts", import.meta.url)).href,
      );
      expect(item.body).toContain("Pull request");
      expect(item.body).toContain("# Example & sons");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

const BLOG_POST: BlogPostMeta = {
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

describe("the desktop blog feed", () => {
  test("round-trips metadata through Beacon's parser; body stays out of line", () => {
    const xml = buildBlogFeedXml([BLOG_POST]);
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
});

test("foreign feed input normalization preserves existing text and coercion timing", () => {
  let conversions = 0;
  const source = {
    toString() {
      conversions++;
      return FEED;
    },
  };
  expect(parseRssFeed(source, "https://example.test/feed.xml")).toEqual(
    parseRssFeed(FEED, "https://example.test/feed.xml"),
  );
  expect(conversions).toBe(1);
  expect(parseRssFeed(null, "https://example.test/feed.xml")).toEqual(
    parseRssFeed("", "https://example.test/feed.xml"),
  );
  expect(looksLikeFeedUrl({ toString: () => "https://example.test/feed.xml" })).toBe(true);
  expect(looksLikeFeedUrl(null)).toBe(false);
  expect(absolutizeItemHtml(null, (url) => url)).toBe("");
  expect(
    absolutizeItemHtml({ toString: () => '<a href="story">Original</a>' }, (url) => "/" + url),
  ).toBe('<a href="/story">Original</a>');
});
