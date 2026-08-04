// RSS 2.0 feed generation for the development blog — pure string in/out so
// bun tests and `scripts/build-blog-feed.mjs` share one implementation.
// Each item carries the FULL rendered post as HTML in `content:encoded`
// (markdown → HTML happens at build time; the renderer is injected so this
// module stays dependency-light). Beacon's RSS backend reads the feed
// generically — nothing at runtime knows these items are "blog posts".
//
// Determinism: no lastBuildDate; item order and every field derive from the
// post files, so re-running on a clean tree produces no diff.

import { type BlogPostMeta, formatBlogDate } from "./posts.ts";

export const BLOG_FEED_PATH = "blog/feed.xml";
export const BLOG_FEED_TITLE = "Development Blog";

function escapeXml(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

function cdata(s: string): string {
  // A literal "]]>" inside content would close the section early — split it.
  return `<![CDATA[${String(s ?? "").replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
}

const RFC822_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RFC822_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** RSS pubDate (RFC 822, always GMT) from a normalized UTC ISO instant. */
export function rfc822FromIso(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${RFC822_DAYS[d.getUTCDay()]}, ${pad(d.getUTCDate())} ${RFC822_MONTHS[d.getUTCMonth()]} ` +
    `${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} GMT`
  );
}

function escapeHtml(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

/**
 * The post's meta header (date · author · PR / session links + tag pills),
 * rendered with INLINE styles: the HTML travels inside an RSS item and gets
 * displayed verbatim by whatever reader loads it, so it can't rely on an
 * app stylesheet being present.
 */
export function metaHeaderHtml(post: BlogPostMeta): string {
  const bits: string[] = [];
  if (post.date) {
    const label = formatBlogDate(post.date, post.slug);
    bits.push(`<time datetime="${escapeHtml(post.date)}">${escapeHtml(label)}</time>`);
  }
  if (post.author) bits.push(escapeHtml(post.author));
  if (post.pr) bits.push(`<a href="${escapeHtml(post.pr)}">Pull request</a>`);
  if (post.session) bits.push(`<a href="${escapeHtml(post.session)}">Session</a>`);
  const line = bits.length
    ? `<p style="opacity:0.75;margin:0 0 14px;padding-bottom:10px;border-bottom:1px solid rgba(128,128,128,0.35)">${bits.join(" · ")}</p>`
    : "";
  const tags =
    post.tags.length > 0
      ? `<p style="margin:0 0 14px">${post.tags
          .map(
            (t) =>
              `<span style="display:inline-block;font-size:0.85em;padding:1px 8px;margin:0 6px 4px 0;border:1px solid rgba(128,128,128,0.4);border-radius:2px">${escapeHtml(t)}</span>`,
          )
          .join("")}</p>`
      : "";
  return line + tags;
}

/**
 * Post-render pass over the body HTML: images get inline sizing (figures,
 * not icons — same reason for inline styles as the meta header).
 */
export function styleBodyHtml(html: string): string {
  return String(html ?? "").replace(
    /<img\b/g,
    '<img style="max-width:100%;height:auto;display:block;margin:14px 0"',
  );
}

/**
 * Build the deterministic RSS 2.0 document. `renderMarkdown` is injected
 * (the builder passes `mdToHtml`); `bodyBySlug` holds each post's markdown
 * body. Relative URLs inside post bodies stay relative — an RSS reader
 * resolves them against the feed URL's directory, and posts + their assets
 * live flat next to `blog/feed.xml`, so they resolve as-is.
 */
export function buildBlogFeedXml(
  posts: readonly BlogPostMeta[],
  bodyBySlug: ReadonlyMap<string, string>,
  renderMarkdown: (md: string) => string,
): string {
  const items = posts.map((post) => {
    const body = bodyBySlug.get(post.slug) ?? "";
    // Prefer the frontmatter title as an H1 when the body doesn't open with one.
    const bodyMd = /^\s*#\s/.test(body) ? body : `# ${post.title}\n\n${body}`;
    const html = metaHeaderHtml(post) + styleBodyHtml(renderMarkdown(bodyMd));
    const lines = [
      "    <item>",
      `      <title>${escapeXml(post.title)}</title>`,
      `      <link>${escapeXml(`${post.slug}.md`)}</link>`,
      `      <guid isPermaLink="false">${escapeXml(post.slug)}</guid>`,
    ];
    const pubDate = rfc822FromIso(post.date);
    if (pubDate) lines.push(`      <pubDate>${pubDate}</pubDate>`);
    if (post.author) lines.push(`      <dc:creator>${escapeXml(post.author)}</dc:creator>`);
    for (const tag of post.tags) lines.push(`      <category>${escapeXml(tag)}</category>`);
    if (post.summary) lines.push(`      <description>${escapeXml(post.summary)}</description>`);
    lines.push(`      <content:encoded>${cdata(html)}</content:encoded>`);
    lines.push("    </item>");
    return lines.join("\n");
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">`,
    `  <channel>`,
    `    <title>${escapeXml(BLOG_FEED_TITLE)}</title>`,
    `    <link>https://yore.computer/</link>`,
    `    <description>Narratives behind the work — the goal, the wrong turns, the bug that ate an afternoon, and what we'd tell the next person.</description>`,
    ...items,
    `  </channel>`,
    `</rss>`,
    ``,
  ].join("\n");
}
