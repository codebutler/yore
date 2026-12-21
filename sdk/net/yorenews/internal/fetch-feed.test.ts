import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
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
    <link rel="related" href="https://github.com/codebutler/pc/pull/1" title="Pull request"/>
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
    try {
      const feed = await fetchRssFeed("blog/feed.xml");
      const item = feed.items[0];
      expect(item.body).toContain("Hello **world**");
      expect(item.format).toBe("md");
      // A relative feed resolves against the site root this module is served
      // from (file:// here), never a page that a host may not have.
      expect(item.baseUrl).toBe(
        new URL("../../../../blog/2026-08-01-example.md", import.meta.url).href,
      );
      expect(item.body).toContain("Pull request");
      expect(item.body).toContain("# Example & sons");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
