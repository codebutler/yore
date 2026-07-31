// Blog store — DOM-free data model: catalog load, post body fetch, back/
// forward history, and HTML assembly for the reader. The view owns only
// widgets + signal wiring (see .claude/rules/gui-apps.md "Views are UI-only").

import { mdToHtml, MARKDOWN_CSS } from "../../markdown.ts";
import {
  type BlogFtsIndex,
  type BlogIndex,
  type BlogPostMeta,
  buildBlogFtsIndex,
  filterPosts,
  formatBlogDate,
  parseFrontmatter,
  rewriteBlogAssetUrls,
  searchableTextFromBody,
  welcomeMarkdown,
} from "./posts.ts";

export type { BlogFtsIndex };

export const TITLE = "Blog";
export const POSTS_INDEX_PATH = "js/apps/blog/posts.json";

/** Content CSS: shared markdown chrome + blog-sized media (MARKDOWN_CSS
 *  shrinks images to inline-icon size for Help; posts need real figures). */
export const BLOG_CSS = `${MARKDOWN_CSS}
.md-doc img {
  height: auto;
  max-width: 100%;
  width: auto;
  display: block;
  margin: 14px 0;
  vertical-align: middle;
  border: 1px solid rgb(var(--c-fg) / 0.2);
  border-radius: 2px;
  background: rgb(var(--c-fg) / 0.04);
}
.md-doc audio,
.md-doc video {
  display: block;
  max-width: 100%;
  margin: 14px 0;
}
.md-doc .blog-meta {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: normal;
  color: rgb(var(--c-fg) / 0.7);
  margin: -8px 0 18px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.15);
}
.md-doc .blog-meta a { color: rgb(var(--c-accent)); }
.md-doc .blog-tags { margin: 0 0 14px; }
.md-doc .blog-tag {
  display: inline-block;
  font-family: 'VT323', monospace;
  font-size: 13px;
  letter-spacing: normal;
  padding: 1px 8px;
  margin: 0 6px 4px 0;
  border-radius: 2px;
  background: rgb(var(--c-accent) / 0.12);
  color: rgb(var(--c-accent));
}
`;

export interface BlogHistory {
  current(): string | null;
  push(value: string, record?: boolean): boolean;
  goBack(): string | null;
  goForward(): string | null;
  canBack(): boolean;
  canForward(): boolean;
}

/** Browser-style history over post slugs (`"welcome"` = home). */
export function createBlogHistory(): BlogHistory {
  const back: string[] = [];
  const forward: string[] = [];
  let current: string | null = null;
  return {
    current: () => current,
    canBack: () => back.length > 0,
    canForward: () => forward.length > 0,
    push(value, record = true) {
      const next = value || "welcome";
      if (next === current) return false;
      if (record && current != null) {
        back.push(current);
        forward.length = 0;
      }
      current = next;
      return true;
    },
    goBack() {
      if (!back.length) return null;
      forward.push(current!);
      current = back.pop()!;
      return current;
    },
    goForward() {
      if (!forward.length) return null;
      back.push(current!);
      current = forward.pop()!;
      return current;
    },
  };
}

export async function loadBlogIndex(): Promise<BlogPostMeta[]> {
  const res = await fetch(POSTS_INDEX_PATH);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${POSTS_INDEX_PATH}`);
  const data = (await res.json()) as BlogIndex;
  return Array.isArray(data.posts) ? data.posts : [];
}

export async function fetchPostSource(path: string): Promise<string> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${path}`);
  return res.text();
}

/**
 * Fetch every post body and build an inverted FTS index (`js/fts.ts`).
 * Runs at Blog app start so `posts.json` stays a thin metadata catalog.
 * Failures skip that body's text (title/summary/tags still index).
 * Inject `fetchSource` in tests.
 */
export async function buildPostFtsIndex(
  posts: readonly BlogPostMeta[],
  fetchSource: (path: string) => Promise<string> = fetchPostSource,
): Promise<BlogFtsIndex> {
  const bodyBySlug = new Map<string, string>();
  await Promise.all(
    posts.map(async (post) => {
      try {
        const source = await fetchSource(post.path);
        const { body } = parseFrontmatter(source);
        bodyBySlug.set(post.slug, searchableTextFromBody(body));
      } catch (err) {
        console.warn(`[blog] search index skip ${post.slug}`, err);
      }
    }),
  );
  return buildBlogFtsIndex(posts, bodyBySlug);
}

export function findPost(posts: readonly BlogPostMeta[], slug: string): BlogPostMeta | undefined {
  return posts.find((p) => p.slug === slug);
}

export function postsMatching(
  posts: readonly BlogPostMeta[],
  query: string,
  fts: BlogFtsIndex | null = null,
): BlogPostMeta[] {
  return filterPosts(posts, query, fts);
}

export function indexingStatus(posts: readonly BlogPostMeta[]): string {
  const n = posts.length;
  return `Indexing search… ${n} post${n === 1 ? "" : "s"}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

function metaHeaderHtml(post: BlogPostMeta): string {
  const bits: string[] = [];
  if (post.date) {
    const label = formatBlogDate(post.date, post.slug);
    bits.push(`<time datetime="${escapeHtml(post.date)}">${escapeHtml(label)}</time>`);
  }
  if (post.author) bits.push(escapeHtml(post.author));
  if (post.pr) {
    bits.push(`<a href="${escapeHtml(post.pr)}">Pull request</a>`);
  }
  if (post.session) {
    bits.push(`<a href="${escapeHtml(post.session)}">Session</a>`);
  }
  const tags =
    post.tags.length > 0
      ? `<div class="blog-tags">${post.tags
          .map((t) => `<span class="blog-tag">${escapeHtml(t)}</span>`)
          .join("")}</div>`
      : "";
  const line = bits.length ? `<p class="blog-meta">${bits.join(" · ")}</p>` : "";
  return line + tags;
}

/** Render a catalog post (or the welcome page) to HTML for the WebView. */
export async function renderPostHtml(
  value: string,
  posts: readonly BlogPostMeta[],
  fetchSource: (path: string) => Promise<string> = fetchPostSource,
): Promise<{ html: string; title: string }> {
  if (!value || value === "welcome") {
    const md = welcomeMarkdown(posts.length);
    return {
      html: `<div class="md-doc">${mdToHtml(md)}</div>`,
      title: TITLE,
    };
  }
  const post = findPost(posts, value);
  if (!post) {
    const md = `# Post not found\n\nNo blog entry named \`${value}\`.`;
    return {
      html: `<div class="md-doc">${mdToHtml(md)}</div>`,
      title: TITLE,
    };
  }
  const source = await fetchSource(post.path);
  const { body } = parseFrontmatter(source);
  // Prefer the frontmatter title as an H1 when the body doesn't open with one.
  const bodyMd = /^\s*#\s/.test(body) ? body : `# ${post.title}\n\n${body}`;
  const html = rewriteBlogAssetUrls(mdToHtml(bodyMd), post.path);
  return {
    html: `<div class="md-doc">${metaHeaderHtml(post)}${html}</div>`,
    title: `${TITLE} — ${post.title}`,
  };
}

export function statusFor(
  posts: readonly BlogPostMeta[],
  filtered: readonly BlogPostMeta[],
  query: string,
): string {
  if (query.trim()) {
    return `${filtered.length} of ${posts.length} post${posts.length === 1 ? "" : "s"}`;
  }
  return `${posts.length} post${posts.length === 1 ? "" : "s"}`;
}
