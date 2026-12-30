import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { bindPortableLinkBase } from "../../../platform/portable-link-base.ts";
import { fetchRssFeed } from "./fetch-feed.ts";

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
    <link rel="related" href="https://github.com/codebutler/yore/pull/1" title="Pull request"/>
    <content type="text/markdown" src="2026-08-01-example.md"/>
  </entry>
</feed>`;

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
    // A program on disk, as this test is.
    const unbind = bindPortableLinkBase("https://desktop.test/yore/");
    try {
      const feed = await fetchRssFeed("blog/feed.xml");
      const item = feed.items[0];
      expect(item.body).toContain("Hello **world**");
      expect(item.format).toBe("md");
      // A relative feed is the public site's: no program carries the blog.
      expect(item.baseUrl).toBe("https://desktop.test/yore/blog/2026-08-01-example.md");
      expect(item.body).toContain("Pull request");
      expect(item.body).toContain("# Example & sons");
    } finally {
      unbind();
      globalThis.fetch = origFetch;
    }
  });
});

describe("fetchRssFeed out-of-line bodies stay on the feed's own site", () => {
  const feedWith = (src: string, link = "post.html") => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title>
  <entry><title>E</title><id>e</id><link rel="alternate" href="${link}"/>
    <summary>Summary only.</summary><content type="text/html" src="${src}"/></entry>
</feed>`;

  async function load(feedUrl: string, src: string, link?: string) {
    const asked: string[] = [];
    const feed = await fetchRssFeed(feedUrl, {
      load: (url) => {
        asked.push(url);
        return Promise.resolve(
          url === feedUrl
            ? { ok: true, status: 200, text: () => Promise.resolve(feedWith(src, link)) }
            : { ok: true, status: 200, text: () => Promise.resolve("SECRET") },
        );
      },
    });
    return { item: feed.items[0], asked };
  }

  test("a body on the feed's origin is read", async () => {
    const { item, asked } = await load("https://news.example/feed.xml", "posts/a.html");
    expect(asked).toContain("https://news.example/posts/a.html");
    expect(item.body).toBe("SECRET");
  });

  for (const src of [
    "file:///etc/passwd",
    "http://127.0.0.1:8080/admin",
    "https://other.example/a.html",
    "data:text/html,SECRET",
  ]) {
    test(`a body at ${src} is never fetched`, async () => {
      const { item, asked } = await load("https://news.example/feed.xml", src);
      expect(asked).toEqual(["https://news.example/feed.xml"]);
      expect(item.body).not.toContain("SECRET");
    });
  }

  test("a feed on disk has no site to read a body from", async () => {
    const { asked } = await load("file:///home/yore/feed.xml", "a.html");
    expect(asked).toEqual(["file:///home/yore/feed.xml"]);
  });

  for (const link of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"]) {
    test(`an item link ${link} is dropped`, async () => {
      const { item } = await load("https://news.example/feed.xml", "posts/a.html", link);
      expect(item.link).toBeUndefined();
    });
  }
});

describe("fetchRssFeed out-of-line bodies do not follow redirects off the site", () => {
  const FEED = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title>
  <entry><title>E</title><id>e</id><summary>Summary only.</summary>
    <content type="text/html" src="posts/a.html"/></entry>
</feed>`;

  test("a body is asked for with redirects refused", async () => {
    const options: unknown[] = [];
    await fetchRssFeed("https://news.example/feed.xml", {
      load: (url, opts) => {
        if (url !== "https://news.example/feed.xml") options.push(opts);
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(FEED) });
      },
    });
    expect(options).toEqual([{ noRedirects: true }]);
  });

  test("a body that ended up on another site is not shown", async () => {
    const feed = await fetchRssFeed("https://news.example/feed.xml", {
      load: (url) =>
        Promise.resolve(
          url === "https://news.example/feed.xml"
            ? { ok: true, status: 200, text: () => Promise.resolve(FEED) }
            : {
                ok: true,
                status: 200,
                url: "http://127.0.0.1:8080/admin",
                text: () => Promise.resolve("SECRET"),
              },
        ),
    });
    expect(feed.items[0].body).not.toContain("SECRET");
  });
});
