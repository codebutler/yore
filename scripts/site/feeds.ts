// The files for machines: the Atom feed, the sitemap and robots.txt.

import type { BlogPostPage } from "./content.ts";
import { escapeHtml } from "./html.ts";
import { toAbsoluteUrl } from "./routes.ts";

const FEED_ENTRIES = 100;

/** Atom 1.0. Authors are optional in a post and required in a feed, so the
 *  feed itself names one. */
export function atomFeed(baseUrl: string, posts: readonly BlogPostPage[]): string {
  const url = (path: string): string => escapeHtml(toAbsoluteUrl(baseUrl, path));
  const entries = posts.slice(0, FEED_ENTRIES).map((post) => {
    const { meta } = post;
    const date = escapeHtml(meta.date);
    return [
      "  <entry>",
      `    <id>${url(post.urlPath)}</id>`,
      `    <title>${escapeHtml(meta.title)}</title>`,
      `    <link rel="alternate" type="text/html" href="${url(post.urlPath)}"/>`,
      `    <published>${date}</published>`,
      `    <updated>${date}</updated>`,
      ...(meta.author ? [`    <author><name>${escapeHtml(meta.author)}</name></author>`] : []),
      ...meta.tags.map((tag) => `    <category term="${escapeHtml(tag)}"/>`),
      ...(meta.summary ? [`    <summary>${escapeHtml(meta.summary)}</summary>`] : []),
      "  </entry>",
    ].join("\n");
  });
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${url("/blog/")}</id>
  <title>Yore development blog</title>
  <updated>${escapeHtml(posts[0]?.meta.date ?? "1970-01-01T00:00:00Z")}</updated>
  <author><name>Yore</name></author>
  <link rel="self" type="application/atom+xml" href="${url("/blog/feed.xml")}"/>
  <link rel="alternate" type="text/html" href="${url("/blog/")}"/>
${entries.join("\n")}
</feed>
`;
}

export interface SitemapEntry {
  readonly path: string;
  /** `YYYY-MM-DD` */
  readonly lastmod?: string;
}

export function sitemapXml(baseUrl: string, entries: readonly SitemapEntry[]): string {
  const urls = entries.map(({ path, lastmod }) => {
    const modified = lastmod ? `<lastmod>${escapeHtml(lastmod)}</lastmod>` : "";
    return `  <url><loc>${escapeHtml(toAbsoluteUrl(baseUrl, path))}</loc>${modified}</url>`;
  });
  return `<?xml version="1.0" encoding="utf-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
}

export function robotsTxt(baseUrl: string): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${toAbsoluteUrl(baseUrl, "/sitemap.xml")}\n`;
}
