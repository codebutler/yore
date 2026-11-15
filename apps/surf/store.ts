// Surf address resolution and the URL/title mirror of Gecko session history.

import {
  resolveHost,
  hostnameFor,
  ensureNetworkForBrowse,
  isReady,
  fetchPage,
} from "../../sdk/system/web.ts";
// ── URL helpers ─────────────────────────────────────────────────────────

export {
  normalizeInput,
  displayUrl,
  canonicalUrl,
  isSurf,
  isHttp,
  fileUrlToVfs,
  isViewSource,
  viewSourceTarget,
  viewSourceUrl,
  sourceLanguage,
  sameAddress,
  type Current,
} from "./address.ts";
import { fileUrlToVfs, isHttp, isSurf, type Current } from "./address.ts";

export interface ServerInfo {
  pubkey: string;
  hostname: string;
  isSelf?: boolean;
}
// ── History (back/forward stacks + current) ─────────────────────────────

export interface HistoryStore {
  current(): Current | null;
  snapshot(): HistorySnapshot;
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

export interface HistorySnapshot {
  readonly entries: readonly Current[];
  readonly currentIndex: number;
}

export function createHistory(): HistoryStore {
  const back: Current[] = [];
  const forward: Current[] = [];
  let current: Current | null = null;

  return {
    current: () => current,
    snapshot: () => ({
      entries: [...back, ...(current ? [current] : []), ...[...forward].reverse()].map((entry) => ({
        ...entry,
      })),
      currentIndex: current ? back.length : -1,
    }),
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
      const previous = back.pop();
      if (previous === undefined) throw new Error("Surf back history stack lost its current entry");
      current = previous;
      return current;
    },
    goForward(): Current | null {
      if (forward.length === 0) return null;
      if (current) back.push(current);
      const next = forward.pop();
      if (next === undefined) throw new Error("Surf forward history stack lost its current entry");
      current = next;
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

// ── Page source (view-source:) ─────────────────────────────────────────

/** A source the desktop could not fetch: what the tab's status screen says. */
export class SourceUnavailable extends Error {
  constructor(
    readonly heading: string,
    message: string,
  ) {
    super(message);
  }
}

/** An address's source text, fetched by the desktop rather than a page's
 *  engine: a typed `view-source:` address, or a Reload of one. Local files
 *  and YoreNet pages come back exactly as served; a web page only when its
 *  server allows cross-origin reads, so View Source on an open page asks the
 *  page's own engine first (tab-view.ts). */
export async function fetchSourceText(url: string): Promise<string> {
  const path = fileUrlToVfs(url);
  if (path) {
    // Loaded on demand so this module stays importable headless.
    const { readBlob } = await import("../../sdk/system/files.ts");
    try {
      return await (await readBlob(path)).text();
    } catch {
      throw new SourceUnavailable("Not found", `${url} could not be read.`);
    }
  }
  if (isSurf(url)) {
    const resolved = resolveSurfUrl(url);
    if (resolved.kind === "connecting")
      throw new SourceUnavailable("Connecting…", `Joining YoreNet — try ${url} again shortly.`);
    if (resolved.kind === "offline")
      throw new SourceUnavailable(
        "Server offline",
        `No server named ${resolved.label} is online right now.`,
      );
    if (resolved.kind === "not-found")
      throw new SourceUnavailable("Not found", `${url} could not be loaded.`);
    const target = new URL(resolved.canonicalUrl);
    try {
      const page = await fetchPage(
        resolved.pubkey,
        target.pathname,
        Object.fromEntries(target.searchParams),
      );
      return page.body;
    } catch {
      throw new SourceUnavailable("Not found", `${url} could not be loaded.`);
    }
  }
  if (isHttp(url)) {
    const { fetch } = await import("../../sdk/net/http.ts");
    try {
      return await (await fetch(url)).text();
    } catch {
      throw new SourceUnavailable(
        "Source unavailable",
        `${url} does not let the desktop read its source directly. Open the page, then choose View Source.`,
      );
    }
  }
  throw new SourceUnavailable(
    "Unsupported address",
    `Surf can show the source of yore://, file://, and http(s):// addresses.`,
  );
}
