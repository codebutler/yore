// Surf address resolution and the URL/title mirror of Gecko session history.

import { resolveHost, hostnameFor, ensureNetworkForBrowse, isReady } from "../../sdk/system/web.ts";
// ── URL helpers ─────────────────────────────────────────────────────────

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
  if (url.startsWith("/")) return vfsToFileUrl(url);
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

export interface ServerInfo {
  pubkey: string;
  hostname: string;
  isSelf?: boolean;
}
// ── History (back/forward stacks + current) ─────────────────────────────

export interface HistoryStore {
  current(): Current | null;
  canBack(): boolean;
  canForward(): boolean;
  /** Push the current page (if any) onto back, clear forward, and make
   * `url` the new current page. Always proceeds (unlike goBack/goForward). */
  navigate(url: string): Current;
  /** Pop the back stack into current (pushing the old current onto
   * forward). Returns null (no-op) if there's nothing to go back to. */
  goBack(): Current | null;
  /** Mirror of goBack for the forward stack. */
  goForward(): Current | null;
  /** Clear the current page without touching the back/forward stacks
   * (matches the classic setBlank, which never touched the stacks). */
  clear(): void;
  /** Mutate the live current object in place (surf canonicalization). */
  patchCurrent(patch: Partial<Current>): void;
}

export function createHistory(): HistoryStore {
  const back: Current[] = [];
  const forward: Current[] = [];
  let current: Current | null = null;

  return {
    current: () => current,
    canBack: () => back.length > 0,
    canForward: () => forward.length > 0,
    navigate(url: string): Current {
      if (current && current.url !== url) {
        back.push(current);
        forward.length = 0;
      }
      current = { url };
      return current;
    },
    goBack(): Current | null {
      if (back.length === 0) return null;
      if (current) forward.push(current);
      current = back.pop()!;
      return current;
    },
    goForward(): Current | null {
      if (forward.length === 0) return null;
      if (current) back.push(current);
      current = forward.pop()!;
      return current;
    },
    clear(): void {
      current = null;
    },
    patchCurrent(patch: Partial<Current>): void {
      if (current) Object.assign(current, patch);
    },
  };
}

// ── yore:// host resolution (sidebar selection sync) ────────────────────

export function resolveSurfHost(url: string): string | null {
  if (!isSurf(url)) return null;
  try {
    const host = decodeURIComponent(new URL(url).hostname || "");
    return resolveHost(host);
  } catch {
    return null;
  }
}

// ── YoreNet address resolution ─────────────────────────────────────────

export interface ResolvedSurf {
  kind: "resolved";
  pubkey: string;
  pathWithQuery: string;
  canonicalUrl: string;
  hostname: string | null;
  authority: string;
}
export interface SurfConnecting {
  kind: "connecting";
  label: string;
  pendingReload: string;
}
export interface SurfOffline {
  kind: "offline";
  label: string;
}
export interface SurfParseFailed {
  kind: "not-found";
}
export type ResolveSurfResult = ResolvedSurf | SurfConnecting | SurfOffline | SurfParseFailed;

// Resolve a friendly address before loading its HTTP gateway in Gecko.
export function resolveSurfUrl(url: string): ResolveSurfResult {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: "not-found" };
  }
  const authority = decodeURIComponent(u.hostname || u.pathname || "");
  const path = u.pathname && u.pathname !== "" ? u.pathname : "/";

  ensureNetworkForBrowse();
  const pubkey = resolveHost(authority);
  if (!pubkey) {
    // Can't resolve yet. While the web is still joining it's transient —
    // show Connecting and retry on ready; once ready it's a real miss.
    if (!isReady()) return { kind: "connecting", label: authority, pendingReload: url };
    return { kind: "offline", label: authority };
  }

  // Canonicalize to the pubkey address; carry the hostname so the blurred
  // bar + titlebar can show the friendly name.
  const pathWithQuery = path + (u.search || "");
  return {
    kind: "resolved",
    pubkey,
    pathWithQuery,
    canonicalUrl: "yore://" + pubkey + pathWithQuery,
    hostname: hostnameFor(pubkey) || null,
    authority,
  };
}
