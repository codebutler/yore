// Atom 1.0 feed generation for the development blog — pure string in/out so
// bun tests and `scripts/build-blog-feed.mjs` share one implementation.
// Each entry points at its markdown file via `<content src>` (RFC 4287
// §4.1.3.2) instead of inlining rendered HTML. Beacon's RSS/Atom backend
// fetches that src and renders it; the committed XML stays a metadata
// catalog so parallel PRs that each add a post conflict on a small insert
// rather than a megabyte of CDATA.
//
// Determinism: no lastBuildDate; item order, `<updated>`, and every field
// derive from the post files, so re-running on a clean tree produces no diff.

import { type BlogPostMeta } from "./posts.ts";

export const BLOG_FEED_PATH = "blog/feed.xml";
export const BLOG_FEED_TITLE = "Development Blog";
export const BLOG_FEED_ID = "https://yore.computer/blog/feed.xml";

function escapeXml(s: string | null | undefined): string {
  return (s ?? "").replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

/**
 * Build the deterministic Atom 1.0 document. Relative `src`/`href` values
 * stay relative — an Atom processor resolves them against the feed URL's
 * directory, and posts live next to `blog/feed.xml`, so they resolve as-is.
 */
export function buildBlogFeedXml(posts: readonly BlogPostMeta[]): string {
  const newest = posts.at(0)?.date || "";
  const entries = posts.map((post) => {
    const href = `${post.slug}.md`;
    const lines = [
      "  <entry>",
      `    <title>${escapeXml(post.title)}</title>`,
      `    <id>${escapeXml(post.slug)}</id>`,
      `    <link rel="alternate" type="text/markdown" href="${escapeXml(href)}"/>`,
    ];
    if (post.date) {
      lines.push(`    <published>${escapeXml(post.date)}</published>`);
      lines.push(`    <updated>${escapeXml(post.date)}</updated>`);
    }
    if (post.author) {
      lines.push(`    <author><name>${escapeXml(post.author)}</name></author>`);
    }
    for (const tag of post.tags) {
      lines.push(`    <category term="${escapeXml(tag)}"/>`);
    }
    if (post.summary) lines.push(`    <summary>${escapeXml(post.summary)}</summary>`);
    if (post.pr) {
      lines.push(`    <link rel="related" href="${escapeXml(post.pr)}" title="Pull request"/>`);
    }
    if (post.session) {
      lines.push(`    <link rel="related" href="${escapeXml(post.session)}" title="Session"/>`);
    }
    lines.push(`    <content type="text/markdown" src="${escapeXml(href)}"/>`);
    lines.push("  </entry>");
    return lines.join("\n");
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<feed xmlns="http://www.w3.org/2005/Atom">`,
    `  <title>${escapeXml(BLOG_FEED_TITLE)}</title>`,
    `  <link rel="alternate" href="https://yore.computer/"/>`,
    `  <link rel="self" href="${escapeXml(BLOG_FEED_ID)}"/>`,
    `  <id>${escapeXml(BLOG_FEED_ID)}</id>`,
    `  <subtitle>Narratives behind the work — the goal, the wrong turns, the bug that ate an afternoon, and what we'd tell the next person.</subtitle>`,
    newest ? `  <updated>${escapeXml(newest)}</updated>` : "",
    ...entries,
    `</feed>`,
    ``,
  ]
    .filter((line) => line !== "")
    .join("\n");
}
