// Surf address normalization and focused/blurred presentation. Pure helpers.

export function vfsToFileUrl(path: string): string {
  return "file://" + path;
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
