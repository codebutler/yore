// Surf address normalization and focused/blurred presentation. Pure helpers.

export function vfsToFileUrl(path: string): string {
  return "file://" + path;
}

/** The address of the file at `path`, whose name may hold what ends or changes
 *  a path in an address: `50%.html`, `a#b.html`. */
export function fileAddress(path: string): string {
  return vfsToFileUrl(path.replace(/[%#?]/g, encodeURIComponent));
}

export function fileUrlToVfs(url: string): string | null {
  if (url.startsWith("file:///")) return "/" + url.slice("file:///".length);
  if (url.startsWith("file://")) return url.slice("file://".length) || "/";
  if (url.startsWith("/")) return url;
  return null;
}

export function isSurf(url: string): boolean {
  return /^yore:\/\//i.test(url);
}
export function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
export function hasScheme(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url);
}

// `view-source:<address>` shows an address's source text in a read-only code
// editor instead of rendering it.
const VIEW_SOURCE = "view-source:";

export function isViewSource(url: string): boolean {
  return url.slice(0, VIEW_SOURCE.length).toLowerCase() === VIEW_SOURCE;
}

/** The address a `view-source:` URL shows the source of, or null when it
 *  names none (empty, or another view-source). */
export function viewSourceTarget(url: string): string | null {
  if (!isViewSource(url)) return null;
  const target = url.slice(VIEW_SOURCE.length).trim();
  return target && !isViewSource(target) ? target : null;
}

/** Two addresses name the same resource (`https://a.test` and
 *  `https://a.test/` do). */
export function sameAddress(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

export function viewSourceUrl(url: string): string {
  return VIEW_SOURCE + url;
}

/** The code editor language for a source address, from its path's
 *  extension: markup unless it names a script, JSON or Markdown. */
export function sourceLanguage(url: string): "html" | "json" | "typescript" | "markdown" {
  const path = url.replace(/[?#].*$/, "").toLowerCase();
  if (path.endsWith(".json")) return "json";
  if (/\.(?:m?js|ts)$/.test(path)) return "typescript";
  if (/\.(?:md|markdown)$/.test(path)) return "markdown";
  return "html";
}

export function normalizeInput(url: string): string {
  url = url.trim();
  if (!url) return "";
  if (isViewSource(url)) {
    const target = viewSourceTarget(url);
    return target ? viewSourceUrl(normalizeInput(target)) : url;
  }
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("/")) return vfsToFileUrl(url);
  // A dotted host (optionally with a port), localhost, or an IPv6 literal
  // is a web address. Single names and peer keys remain YoreNet addresses.
  if (/^(?:[^\s/:?#]+\.[^\s/:?#]+|localhost|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(url)) {
    return "https://" + url;
  }
  if (!hasScheme(url)) return "yore://" + url.replace(/^\/+/, "") + (url.includes("/") ? "" : "/");
  return url;
}

// The URL bar shows a friendly form (yore://<hostname>/…) when blurred and
// the real underlying address (yore://<pubkey>/…) when focused — like a
// real browser. `current` carries {url, pubkey, hostname, path} for surf
// pages; for local/blank pages just {url}.
export interface Current {
  url: string;
  pubkey?: string | null;
  hostname?: string | null;
  path?: string | null;
}

export function displayUrl(cur: Current | null): string {
  if (!cur || !cur.url) return "";
  if (cur.pubkey && cur.hostname) return "yore://" + cur.hostname + (cur.path || "/");
  return cur.url;
}

// Keep the peer identity independent of any friendly URL reported by Gecko.
export function canonicalUrl(cur: Current | null): string {
  if (!cur) return "";
  if (cur.pubkey) return "yore://" + cur.pubkey + (cur.path || "/");
  return cur.url;
}

/** One breadcrumb of an address bar (the address field's `AddressCrumb`). */
export interface Crumb {
  readonly label: string;
  /** Where pressing it goes; none for one that is not a link. */
  readonly address?: string;
  /** Drawn right after the one before, with no separator. */
  readonly joined?: boolean;
  /** Always in view, however long the rest is (the origin). */
  readonly pinned?: boolean;
}

/** A path segment as people read it (`Welcome%20to` → `Welcome to`),
 *  except characters that would change what it appears to say: a decoded
 *  `/`, `?` or `#` would read as structure (`evil.test/bank.test%2Flogin`
 *  must not look like a second host), and control or bidi characters can
 *  reorder or hide text. Those stay encoded. */
function readable(segment: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return segment;
  }
  return decoded.replace(/[/?#%\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => encodeURIComponent(ch));
}

/** The crumbs an address is shown as: its origin, then each part of its
 *  path, the last carrying the query and fragment. `file:` addresses read
 *  `file:///` and then the folders, like a path. */
export function addressCrumbs(address: string): Crumb[] {
  if (!address) return [];
  if (isViewSource(address)) return [{ label: address }];
  const file = /^file:\/\//i.test(address) ? fileUrlToVfs(address) : null;
  let origin: string;
  let originAddress: string;
  let path: string;
  let tail = "";
  if (file !== null) {
    const at = file.search(/[?#]/);
    path = at < 0 ? file : file.slice(0, at);
    tail = at < 0 ? "" : file.slice(at);
    origin = "file:///";
    originAddress = "file:///";
  } else {
    // Parsed as navigation parses it, never by pattern: userinfo
    // (`bank.test@evil.test`) and a special scheme's backslashes must read
    // exactly as the engine will treat them.
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return [{ label: address }];
    }
    if (!url.host) return [{ label: address }];
    origin = `${url.protocol}//${url.host}`;
    originAddress = origin + "/";
    path = url.pathname;
    tail = url.search + url.hash;
  }
  const segments = path.split("/").filter(Boolean);
  // The origin never scrolls away: it is who you are talking to.
  const crumbs: Crumb[] = [{ label: origin, address: originAddress, pinned: true }];
  let walked = file !== null ? "file://" : origin;
  segments.forEach((segment, index) => {
    walked += "/" + segment;
    const last = index === segments.length - 1;
    crumbs.push({
      label: last ? readable(segment) + tail : readable(segment),
      address: walked + (last ? (path.endsWith("/") ? "/" : "") + tail : "/"),
      joined: file !== null && index === 0,
    });
  });
  if (segments.length === 0 && tail) crumbs.push({ label: tail, address: originAddress + tail });
  return crumbs;
}

/** A completion row (the address field's `AddressCompletion`). */
export interface Suggestion {
  readonly address: string;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: string;
}

const MAX_SUGGESTIONS = 8;

/** What typing `text` completes to: bookmarks, then pages visited, whose
 *  address or title holds the text. */
export function addressSuggestions(
  text: string,
  bookmarks: readonly { url: string; title: string }[],
  visited: readonly string[],
): Suggestion[] {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  const add = (suggestion: Suggestion) => {
    if (out.length >= MAX_SUGGESTIONS || seen.has(suggestion.address)) return;
    seen.add(suggestion.address);
    out.push(suggestion);
  };
  for (const bookmark of bookmarks)
    if (bookmark.url.toLowerCase().includes(query) || bookmark.title.toLowerCase().includes(query))
      add({ address: bookmark.url, label: bookmark.title, detail: bookmark.url, icon: "bookmark" });
  for (const url of visited)
    if (url && !isViewSource(url) && url.toLowerCase().includes(query))
      add({ address: url, label: url, icon: "clock" });
  return out;
}
