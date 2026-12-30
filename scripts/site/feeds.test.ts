import { expect, test } from "bun:test";
import type { BlogPostPage } from "./content.ts";
import { atomFeed, robotsTxt, sitemapXml } from "./feeds.ts";

const BASE = "https://codebutler.github.io/yore";
const post = (slug: string, title = slug): BlogPostPage => ({
  meta: {
    slug,
    title,
    date: "2026-12-24T10:00:00Z",
    tags: ["wine & cheese"],
    summary: "Less < more",
  } as BlogPostPage["meta"],
  body: "",
  urlPath: `/blog/${slug}/`,
});

test("the feed is Atom with full, escaped addresses and text", () => {
  const xml = atomFeed(BASE, [post("one", "A & B")]);
  expect(xml).toStartWith(
    '<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">',
  );
  expect(xml).toContain("<title>A &amp; B</title>");
  expect(xml).toContain("<summary>Less &lt; more</summary>");
  expect(xml).toContain('<category term="wine &amp; cheese"/>');
  expect(xml).toContain(`<id>${BASE}/blog/one/</id>`);
  expect(xml).toContain(
    `<link rel="self" type="application/atom+xml" href="${BASE}/blog/feed.xml"/>`,
  );
  expect(xml).toContain("<author><name>Yore</name></author>");
  expect(xml).toContain("<updated>2026-12-24T10:00:00Z</updated>");
});

test("the feed holds the newest hundred posts", () => {
  const posts = Array.from({ length: 120 }, (_, i) => post(`p${String(i)}`));
  const xml = atomFeed(BASE, posts);
  expect(xml.match(/<entry>/g)).toHaveLength(100);
  expect(xml).toContain("/blog/p0/");
  expect(xml).not.toContain("/blog/p100/");
});

test("sitemap and robots carry the base path", () => {
  const xml = sitemapXml(BASE, [{ path: "/" }, { path: "/blog/one/", lastmod: "2026-12-24" }]);
  expect(xml).toContain(`<url><loc>${BASE}/</loc></url>`);
  expect(xml).toContain(`<url><loc>${BASE}/blog/one/</loc><lastmod>2026-12-24</lastmod></url>`);
  expect(robotsTxt(BASE)).toContain(`Sitemap: ${BASE}/sitemap.xml`);
});
