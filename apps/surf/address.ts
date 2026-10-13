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

export function normalizeInput(url: string): string {
  url = url.trim();
  if (!url) return "";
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
