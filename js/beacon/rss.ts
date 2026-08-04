// Beacon's RSS backend — parse an RSS 2.0 (or loose Atom-ish) document into
// the reader's BeaconEvent shape. Pure string in / data out, no DOMParser
// (bun-testable headless); fetching lives in the small `fetchRssFeed`
// wrapper at the bottom, with the base-URL resolver injected so the parse
// path stays pure.
//
// A subscribed RSS feed is identified by its URL — that URL plays the role
// a peer's pubkey plays for P2P feeds (it's the event `author`, the sidebar
// value, and the subscription id). Items map: guid→id, title→title,
// content:encoded/description→body (HTML), pubDate→ts.

export interface RssItem {
  /** Stable id: the item guid, else link, else title#pubDate. */
  id: string;
  /** The feed URL (the subscription id / event author). */
  author: string;
  ts: number;
  title: string;
  /** Item HTML (content:encoded, else description). */
  body: string;
  /** Item link, resolved against the feed URL when relative. */
  link?: string;
  /** Marks the body as prerendered HTML (P2P posts carry markdown). */
  format: "html";
}

export interface RssFeed {
  title: string;
  items: RssItem[];
}

/** True when a "Follow Feed" input looks like a feed URL, not a pubkey. */
export function looksLikeFeedUrl(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return true;
  // A relative same-origin path to an XML feed (the built-in dev blog).
  return /^[\w./-]+\.(xml|rss|atom)$/i.test(s);
}

function decodeEntities(s: string): string {
  return String(s ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Extract the text of the FIRST <tag>…</tag> in `xml`, handling CDATA and
// entity-encoded content. Tag match is namespace-tolerant (`content:encoded`
// is looked up literally; plain names also match a namespaced form).
function tagText(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, "i");
  const m = re.exec(xml);
  if (!m) return "";
  const inner = m[1].trim();
  if (inner.includes("<![CDATA[")) {
    // Concatenate every CDATA section (a split "]]>" arrives as several).
    let out = "";
    const cdataRe = /<!\[CDATA\[([\s\S]*?)]]>/g;
    let c: RegExpExecArray | null;
    while ((c = cdataRe.exec(inner))) out += c[1];
    return out.trim();
  }
  return decodeEntities(inner).trim();
}

/**
 * Parse an RSS 2.0 document. Tolerant: missing fields degrade (no pubDate →
 * ts 0, no guid → link/title fallback); a document with no <item>s yields an
 * empty list rather than throwing.
 */
export function parseRssFeed(xml: string, feedUrl: string): RssFeed {
  const src = String(xml ?? "");
  const items: RssItem[] = [];
  const itemRe = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(src))) {
    const it = m[2];
    const title = tagText(it, "title");
    const guid = tagText(it, "guid") || tagText(it, "id");
    const link = tagText(it, "link") || linkHref(it);
    const body =
      tagText(it, "content:encoded") ||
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
    if (!key.trim() && !title && !body) continue;
    items.push({
      id: `rss:${feedUrl}#${key}`,
      author: feedUrl,
      ts,
      title: title || "(untitled)",
      body,
      link: link || undefined,
      format: "html",
    });
  }
  // Channel title = the first <title> OUTSIDE any item (RSS puts it first).
  const headEnd = src.search(/<(item|entry)[\s>]/i);
  const head = headEnd >= 0 ? src.slice(0, headEnd) : src;
  return { title: tagText(head, "title"), items };
}

// Atom-style <link href="…"/> (self-closing, no text content).
function linkHref(xml: string): string {
  const m = /<link\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*\/?>/i.exec(xml);
  return m ? decodeEntities(m[1]) : "";
}

/**
 * Rewrite relative `src`/`href` in item HTML to absolute URLs against the
 * feed's own URL — standard reader behavior (an image referenced as
 * `foo.png` in a feed at `blog/feed.xml` lives at `blog/foo.png`). The
 * `resolve` function is injected: the app passes a location-aware resolver,
 * tests pass a pure one.
 */
export function absolutizeItemHtml(html: string, resolve: (rel: string) => string): string {
  return String(html ?? "").replace(
    /\b(src|href)=(["'])([^"']+)\2/gi,
    (full, attr: string, quote: string, url: string) => {
      if (/^(https?:|data:|mailto:|blob:|#|\/\/)/i.test(url)) return full;
      try {
        return `${attr}=${quote}${resolve(url)}${quote}`;
      } catch {
        return full;
      }
    },
  );
}

/**
 * Fetch + parse one RSS feed and absolutize its item HTML. Returns the
 * channel title and BeaconEvent-shaped items. Throws on network/HTTP
 * failure — the caller decides how loudly a broken feed fails.
 */
export async function fetchRssFeed(url: string): Promise<RssFeed> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  const feed = parseRssFeed(await res.text(), url);
  const base = new URL(url, location.href);
  const resolve = (rel: string) => new URL(rel, base).href;
  for (const item of feed.items) {
    item.body = absolutizeItemHtml(item.body, resolve);
    if (item.link && !/^[a-z][a-z0-9+.-]*:/i.test(item.link)) {
      item.link = resolve(item.link);
    }
  }
  return feed;
}
