// YoreNews's RSS/Atom fetcher: loads a feed, dereferences Atom `<content
// src>` (Markdown bodies become Markdown articles), and absolutizes item
// links and HTML against the feed's own address. The parse is the pure
// sdk/lib/rss.ts.

import { portableLinkBase } from "../../../platform/portable-link-base.ts";
import { parseFrontmatter } from "../../../lib/blog/posts.ts";
import {
  absolutizeItemHtml,
  entryMetaMarkdown,
  parseRssFeed,
  type RssFeed,
  type RssItem,
} from "../../../lib/rss.ts";
import { webFetch } from "../../../platform/web-fetch.ts";

function looksLikeMarkdown(type: string, src: string): boolean {
  const t = type.toLowerCase();
  if (t.includes("markdown")) return true;
  return /\.md($|[?#])/i.test(src);
}

function resolveUrl(rel: string, base: URL): string {
  return new URL(rel, base).href;
}

function absolutizeIfRelative(url: string | undefined, base: URL): string | undefined {
  if (!url) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return resolveUrl(url, base);
}

/** Schemes a feed may never hand the reader as a link: script, local files
 *  and inline documents. Anything else (http(s), mailto, an app's own
 *  scheme) goes through the URL registry like any link. */
const UNSAFE_LINK = /^\s*(javascript|vbscript|file|data|blob):/i;

/** A feed's link, absolutized, or undefined when its scheme is unsafe. */
function safeLink(url: string | undefined, base: URL): string | undefined {
  const absolute = absolutizeIfRelative(url, base);
  return absolute && UNSAFE_LINK.test(absolute) ? undefined : absolute;
}

/** Whether an entry's out-of-line body may be fetched: only from the feed's
 *  own origin, over http(s). So a feed cannot make the reader fetch a local
 *  file, a loopback service or another host (SSRF). */
function sameSite(src: URL, base: URL): boolean {
  return /^https?:$/.test(base.protocol) && src.origin === base.origin;
}

/** What a feed loader answers: the part of a fetch Response the reader reads. */
export interface FeedReply {
  readonly ok: boolean;
  readonly status: number;
  /** The address the reply finally came from, when the loader knows it
   *  (a fetch Response's `url` after redirects). */
  readonly url?: string;
  text(): Promise<string>;
}

/** How one address is loaded. */
export interface FeedLoadOptions {
  /** Refuse a redirect (an entry's body: it must stay on the feed's site,
   *  and a redirect could leave it). */
  readonly noRedirects?: boolean;
}

/** Loads one address (the feed, or an entry's out-of-line body). */
export type FeedLoader = (url: string, options?: FeedLoadOptions) => Promise<FeedReply>;

/** Where a feed is loaded from: the web, and the site's root by default. */
export interface FeedSource {
  /** Loads an address; `fetch` without the cache by default. */
  readonly load?: FeedLoader;
  /** The site's root a relative feed resolves against (`siteRoot()` by default). */
  readonly root?: string;
}

const webLoad: FeedLoader = (url, options) =>
  webFetch(url, { cache: "no-cache", ...(options?.noRedirects ? { redirect: "error" } : {}) });

async function fillOutOfLineContent(item: RssItem, base: URL, load: FeedLoader): Promise<void> {
  const src = item.contentSrc;
  if (!src) return;
  try {
    const srcUrl = resolveUrl(src, base);
    if (!sameSite(new URL(srcUrl), base)) return;
    // No redirects: a same-site address must not bounce the read elsewhere.
    // A loader that followed one anyway is checked by where it ended.
    const res = await load(srcUrl, { noRedirects: true });
    if (!res.ok) return;
    if (res.url && !sameSite(new URL(res.url), base)) return;
    const raw = await res.text();
    if (looksLikeMarkdown(item.contentType || "", src)) {
      const { body } = parseFrontmatter(raw);
      const bodyMd = /^\s*#\s/.test(body)
        ? body
        : item.title && item.title !== "(untitled)"
          ? `# ${item.title}\n\n${body}`
          : body;
      item.body = [entryMetaMarkdown(item), bodyMd].filter(Boolean).join("\n\n");
      item.format = "md";
      item.baseUrl = srcUrl;
    } else {
      item.body = raw;
    }
  } catch {
    // Leave the summary in place — one missing body must not fail the feed.
  }
}

/** Where blog/ and apps/ sit, from this module's address. */
const OWN_ROOT = new URL("../../../../", import.meta.url);

/** The site's root: the one a page was served from. A program on disk reads
 *  the public one, for no package holds the blog: it is over 150 MB with its
 *  pictures, and has a new post most days. */
function siteRoot(): string {
  return /^https?:$/.test(OWN_ROOT.protocol) ? OWN_ROOT.href : portableLinkBase();
}

/**
 * Fetch + parse one RSS/Atom feed, dereference Atom `<content src>`, and
 * absolutize item HTML. Returns the channel title and BeaconEvent-shaped
 * items. Throws on network/HTTP failure of the feed itself — a missing
 * out-of-line body degrades to the entry's summary.
 */
export async function fetchRssFeed(url: string, source: FeedSource = {}): Promise<RssFeed> {
  const load = source.load ?? webLoad;
  // A relative feed (the built-in dev blog, "blog/feed.xml") is the site's
  // own, not the page's: a program has no page.
  const base = URL.canParse(url) ? new URL(url) : new URL(url, source.root ?? siteRoot());
  const res = await load(base.href);
  if (!res.ok) throw new Error(`HTTP ${String(res.status)} loading ${url}`);
  const feed = parseRssFeed(await res.text(), url);
  await Promise.all(feed.items.map((item) => fillOutOfLineContent(item, base, load)));
  const resolve = (rel: string) => resolveUrl(rel, base);
  for (const item of feed.items) {
    if (item.format === "html") item.body = absolutizeItemHtml(item.body, resolve);
    item.link = safeLink(item.link, base);
    if (item.related)
      item.related = item.related.filter((rel) => {
        const href = safeLink(rel.href, base);
        if (!href) return false;
        rel.href = href;
        return true;
      });
  }
  return feed;
}
