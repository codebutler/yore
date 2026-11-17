// Beacon's RSS / Atom backend — parse an RSS 2.0 or Atom 1.0 document into
// the reader's BeaconEvent shape. Pure string in / data out, no DOMParser
// (bun-testable headless); fetching lives in `fetchRssFeed` at the bottom,
// with the base-URL resolver injected so the parse path stays pure.
//
// A subscribed feed is identified by its URL — that URL plays the role a
// peer's pubkey plays for P2P feeds (it's the event `author`, the sidebar
// value, and the subscription id). Items map: guid/id→id, title→title,
// inline content:encoded/content/description/summary→body (HTML), or Atom
// `<content src>` (RFC 4287 §4.1.3.2) which fetchRssFeed dereferences.
// pubDate/published→ts.

import { escapeHtml } from "../../../sdk/lib/markdown.ts";
import { parseFrontmatter } from "../../../sdk/lib/blog/posts.ts";
import { itemAt } from "../../../sdk/std/array.ts";

export interface RssRelatedLink {
  href: string;
  title: string;
}

export interface RssItem {
  /** Stable id: the item guid, else link, else title#pubDate. */
  id: string;
  /** The feed URL (the subscription id / event author). */
  author: string;
  ts: number;
  title: string;
  /** Item body: inline HTML, or Markdown when fetched as Markdown. */
  body: string;
  /** Item link, resolved against the feed URL when relative. */
  link?: string;
  /** The body format selects the semantic document or isolated HTML reader. */
  format: "html" | "md";
  /** Base address for relative Markdown links and images. */
  baseUrl?: string;
  /** Atom `<content src>` — fetched by `fetchRssFeed`. */
  contentSrc?: string;
  /** Atom `<content type>` (advisory MIME type). */
  contentType?: string;
  /** Raw guid / atom:id (the slug, for the built-in blog). */
  guid?: string;
  /** dc:creator / atom:author name. */
  creator?: string;
  categories?: string[];
  related?: RssRelatedLink[];
}

export interface RssFeed {
  title: string;
  items: RssItem[];
}

function captureAt(match: RegExpExecArray, index: number): string {
  return match[index] ?? "";
}

/** True when a "Follow Feed" input looks like a feed URL, not a pubkey. */
export function looksLikeFeedUrl(raw: unknown): boolean {
  const feedTarget: unknown = raw || "";
  const s = String(feedTarget).trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return true;
  // A relative same-origin path to an XML feed (the built-in dev blog).
  return /^[\w./-]+\.(xml|rss|atom)$/i.test(s);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attr(attrs: string, name: string): string {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs);
  return m ? decodeEntities(captureAt(m, 1)) : "";
}

// Extract the text of the FIRST <tag>…</tag> in `xml`, handling CDATA and
// entity-encoded content. Tag match is namespace-tolerant (`content:encoded`
// is looked up literally; plain names also match a namespaced form).
function tagText(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, "i");
  const m = re.exec(xml);
  if (!m) return "";
  const inner = captureAt(m, 1).trim();
  if (inner.includes("<![CDATA[")) {
    // Concatenate every CDATA section (a split "]]>" arrives as several).
    let out = "";
    const cdataRe = /<!\[CDATA\[([\s\S]*?)]]>/g;
    let c: RegExpExecArray | null;
    while ((c = cdataRe.exec(inner))) out += captureAt(c, 1);
    return out.trim();
  }
  return decodeEntities(inner).trim();
}

function parseLinks(xml: string): { rel: string; href: string; title: string; type: string }[] {
  const out: { rel: string; href: string; title: string; type: string }[] = [];
  const re = /<link\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const href = attr(captureAt(m, 1), "href");
    if (!href) continue;
    out.push({
      rel: (attr(captureAt(m, 1), "rel") || "alternate").toLowerCase(),
      href,
      title: attr(captureAt(m, 1), "title"),
      type: attr(captureAt(m, 1), "type"),
    });
  }
  return out;
}

function parseCategories(xml: string): string[] {
  const out: string[] = [];
  const re = /<category\b([^>]*)(?:\/>|>([\s\S]*?)<\/category\s*>)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const term = attr(captureAt(m, 1) || "", "term");
    const text = decodeEntities((captureAt(m, 2) || "").trim());
    const val = term || text;
    if (val) out.push(val);
  }
  return out;
}

function parseAuthorName(xml: string): string {
  const block = /<author\b[^>]*>([\s\S]*?)<\/author\s*>/i.exec(xml);
  if (block) {
    const name =
      tagText(captureAt(block, 1), "name") ||
      decodeEntities(
        captureAt(block, 1)
          .replace(/<[^>]+>/g, "")
          .trim(),
      );
    if (name) return name;
  }
  return tagText(xml, "dc:creator");
}

function parseContentSrc(xml: string): { src: string; type: string } | null {
  const m = /<content\b([^>]*)/i.exec(xml);
  if (!m) return null;
  const src = attr(captureAt(m, 1), "src");
  if (!src) return null;
  return { src, type: attr(captureAt(m, 1), "type") };
}

/** Calendar day for the in-article meta line (`YYYY-MM-DD`). */
function dateLabel(ts: number, guid?: string): string {
  const fromSlug = guid && /^(\d{4}-\d{2}-\d{2})/.exec(guid);
  if (fromSlug) return captureAt(fromSlug, 1);
  if (!ts) return "";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${String(d.getUTCFullYear())}-${mo}-${day}`;
}

/** Metadata remains Markdown too, so the article has one document pipeline. */
export function entryMetaMarkdown(item: RssItem): string {
  const literal = (text: string) => escapeHtml(text).replace(/[\\`*_[\]]/g, "\\$&");
  const meta = [dateLabel(item.ts, item.guid), item.creator]
    .filter((text): text is string => Boolean(text))
    .map(literal);
  for (const link of item.related || []) {
    if (link.href)
      meta.push(`[${literal(link.title || link.href)}](<${link.href.replace(/>/g, "%3E")}>)`);
  }
  const tags = (item.categories || []).map(literal).join(" · ");
  return [meta.join(" · "), tags].filter(Boolean).join("\n\n");
}

function looksLikeMarkdown(type: string, src: string): boolean {
  const t = type.toLowerCase();
  if (t.includes("markdown")) return true;
  return /\.md($|[?#])/i.test(src);
}

/**
 * Parse an RSS 2.0 or Atom 1.0 document. Tolerant: missing fields degrade
 * (no pubDate → ts 0, no guid → link/title fallback); a document with no
 * <item>/<entry>s yields an empty list rather than throwing. Out-of-line
 * Atom `<content src>` is recorded on the item; `fetchRssFeed` dereferences it.
 */
export function parseRssFeed(xml: unknown, feedUrl: string): RssFeed {
  const feedSource: unknown = xml ?? "";
  const src = String(feedSource);
  const items: RssItem[] = [];
  const itemRe = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(src))) {
    const it = captureAt(m, 2);
    const title = tagText(it, "title");
    const guid = tagText(it, "guid") || tagText(it, "id");
    const links = parseLinks(it);
    const alternate = links.find((l) => l.rel === "alternate") || itemAt(links, 0);
    const link = tagText(it, "link") || alternate?.href || "";
    const outOfLine = parseContentSrc(it);
    const body = outOfLine
      ? tagText(it, "summary") || tagText(it, "description")
      : tagText(it, "content:encoded") ||
        tagText(it, "content") ||
        tagText(it, "description") ||
        tagText(it, "summary");
    const dateRaw =
      tagText(it, "pubDate") ||
      tagText(it, "published") ||
      tagText(it, "updated") ||
      tagText(it, "dc:date");
    const ts = Date.parse(dateRaw) || 0;
    const key = guid || link || `${title}#${dateRaw}`;
    if (!key.trim() && !title && !body && !outOfLine) continue;
    const related = links
      .filter((l) => l.rel === "related" && l.href)
      .map((l) => ({ href: l.href, title: l.title }));
    items.push({
      id: `rss:${feedUrl}#${key}`,
      author: feedUrl,
      ts,
      title: title || "(untitled)",
      body,
      link: link || undefined,
      format: "html",
      contentSrc: outOfLine?.src,
      contentType: outOfLine?.type,
      guid: guid || undefined,
      creator: parseAuthorName(it) || undefined,
      categories: parseCategories(it),
      related: related.length ? related : undefined,
    });
  }
  // Channel/feed title = the first <title> OUTSIDE any item (RSS puts it first).
  const headEnd = src.search(/<(item|entry)[\s>]/i);
  const head = headEnd >= 0 ? src.slice(0, headEnd) : src;
  return { title: tagText(head, "title"), items };
}

/**
 * Rewrite relative `src`/`href` in item HTML to absolute URLs against the
 * feed's own URL — standard reader behavior (an image referenced as
 * `foo.png` in a feed at `blog/feed.xml` lives at `blog/foo.png`). The
 * `resolve` function is injected: the app passes a location-aware resolver,
 * tests pass a pure one.
 */
export function absolutizeItemHtml(html: unknown, resolve: (rel: string) => string): string {
  const itemContent: unknown = html ?? "";
  return String(itemContent).replace(
    /\b(src|href)=(["'])([^"']+)\2/gi,
    (full, attrName: string, quote: string, url: string) => {
      if (/^(https?:|data:|mailto:|blob:|#|\/\/)/i.test(url)) return full;
      try {
        return `${attrName}=${quote}${resolve(url)}${quote}`;
      } catch {
        return full;
      }
    },
  );
}

function resolveUrl(rel: string, base: URL): string {
  return new URL(rel, base).href;
}

function absolutizeIfRelative(url: string | undefined, base: URL): string | undefined {
  if (!url) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return resolveUrl(url, base);
}

async function fillOutOfLineContent(item: RssItem, base: URL): Promise<void> {
  const src = item.contentSrc;
  if (!src) return;
  try {
    const srcUrl = resolveUrl(src, base);
    const res = await fetch(srcUrl, { cache: "no-cache" });
    if (!res.ok) return;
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

/** The site's root (where blog/ and apps/ sit), from this module's address. */
const SITE_ROOT = new URL("../../../", import.meta.url);

/**
 * Fetch + parse one RSS/Atom feed, dereference Atom `<content src>`, and
 * absolutize item HTML. Returns the channel title and BeaconEvent-shaped
 * items. Throws on network/HTTP failure of the feed itself — a missing
 * out-of-line body degrades to the entry's summary.
 */
export async function fetchRssFeed(url: string): Promise<RssFeed> {
  // A relative feed (the built-in dev blog, "blog/feed.xml") is the site's
  // own: resolve it against the site root this module is served from, not
  // the page. The native desktop has no page, and its fetch refused it.
  const base = new URL(url, SITE_ROOT);
  const res = await fetch(base, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)} loading ${url}`);
  const feed = parseRssFeed(await res.text(), url);
  await Promise.all(feed.items.map((item) => fillOutOfLineContent(item, base)));
  const resolve = (rel: string) => resolveUrl(rel, base);
  for (const item of feed.items) {
    if (item.format === "html") item.body = absolutizeItemHtml(item.body, resolve);
    item.link = absolutizeIfRelative(item.link, base);
    if (item.related) {
      for (const rel of item.related) rel.href = absolutizeIfRelative(rel.href, base) || rel.href;
    }
  }
  return feed;
}
