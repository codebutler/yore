// Surf store — the DOM-free data model behind the view: URL helpers, the
// back/forward history stack, and the VFS / net-web page-loading operations
// (loadLocal's VFS walk, loadSurf's authority/path/query resolution +
// fetchPage/fetchPost calls). The view (view.ts) owns ONLY widget
// construction, deciding which message screen a store result maps to, and
// the actual iframe/urlbar/title DOM writes — see .claude/rules/gui-apps.md
// "Views are UI-only" (issue #438 W3).
//
// Page-loading functions return discriminated results (or, where the
// classic code painted mid-flight — loadSurf's canonicalization, loadLocal's
// title-before-fetch — accept a small callback) so the view can reproduce
// the exact original paint sequence without owning any of the decision
// logic itself.

import { resolveAlias, stat as vfsStat, list as vfsList } from "../../sdk/system/files.ts";
import { escapeHtml, isHtmlPath } from "../../sdk/lib/markdown.ts";
import { SCROLLBAR_CSS } from "../../sdk/platform/renderer/dom/base-styles.ts";
import {
  resolveHost,
  hostnameFor,
  fetchPage,
  fetchPost,
  ensureNetworkForBrowse,
  isReady,
  getServers,
} from "../../sdk/system/web.ts";
export {
  GECKO_FLAG_KEY,
  isGeckoEnabled,
  setGeckoEnabled,
  isAboutFlags,
  aboutFlagsAction,
} from "./gecko-flag.ts";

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
export interface NetError {
  code?: string;
}
interface PageResult {
  body?: unknown;
  path?: string;
  hostname?: unknown;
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

function isSelfPubkey(pubkey: string): boolean {
  const self = (getServers() as ServerInfo[]).find((s) => s.isSelf);
  return !!self && self.pubkey === pubkey;
}

// ── Local (file://) page loading ────────────────────────────────────────

export interface FileEntry {
  type?: string;
  title?: string;
  name?: string;
  path?: string;
  body?: unknown;
  file?: string;
}

export type LocalLoadResult =
  | { kind: "not-found" }
  | { kind: "markdown"; text: string; isHtml: boolean }
  | { kind: "src"; url: string };

// `onLabel` fires exactly where the classic loadLocal called setLabel — for
// the .md-fetch branch that's BEFORE the network await, so a fetch that
// resolves to "not found" still briefly painted the entry's title first.
export async function loadLocalPage(
  url: string,
  vfsPathIn: string,
  onLabel?: (label: string | null) => void,
): Promise<LocalLoadResult> {
  let vfsPath = vfsPathIn;
  let entry: FileEntry | null = null;
  try {
    entry = ((await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath))) as FileEntry | null;
  } catch {
    /* fall through */
  }

  if (entry && entry.type === "folder") {
    const home = await resolveLocalHome(vfsPath);
    if (home) {
      entry = home;
      vfsPath = home.path || vfsPath;
    }
  }

  if (entry && (entry.type === "webpage" || entry.type === "note")) {
    // file:// is a raw VFS view — render the stored markdown as-is, never
    // executing `<?wren ?>`. To run your own site's scripts, view it via
    // its yore://<pubkey>/ address ("My Site"), which loops back through
    // the host the same way a peer's request does.
    onLabel?.(entry.title || entry.name || null);
    if (typeof entry.body === "string") {
      return {
        kind: "markdown",
        text: entry.body,
        isHtml: isHtmlPath(entry.path || entry.name || vfsPath),
      };
    } else if (entry.file && entry.file.endsWith(".md")) {
      const text = await fetchText(entry.file);
      if (text == null) return { kind: "not-found" };
      return { kind: "markdown", text, isHtml: false };
    } else if (entry.file) {
      return { kind: "src", url: entry.file };
    }
    return { kind: "markdown", text: "", isHtml: false };
  }
  return { kind: "not-found" };
}

async function resolveLocalHome(folderPath: string): Promise<FileEntry | null> {
  let entries: FileEntry[] = [];
  try {
    entries = (await vfsList(folderPath)) as FileEntry[];
  } catch {
    return null;
  }
  const pages = entries.filter((e) => e.type === "webpage" || e.type === "note");
  const idx = pages.find((e) => /^index(\.\w+)?$/i.test(e.name || ""));
  const pick = idx || pages[0];
  if (!pick || !pick.path) return null;
  try {
    return (await vfsStat(pick.path)) as FileEntry;
  } catch {
    return null;
  }
}

async function fetchText(fileUrl: string): Promise<string | null> {
  try {
    const res = await fetch(fileUrl);
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.text();
  } catch {
    return null;
  }
}

// ── yore:// page loading ─────────────────────────────────────────────────

export interface ResolvedSurf {
  kind: "resolved";
  pubkey: string;
  path: string; // pathname only (no query string)
  query: Record<string, string>;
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

// authority/path/query extraction + resolveHost — the synchronous half of
// the classic loadSurf, before the canonicalization paint + fetchPage await.
export function resolveSurfUrl(url: string): ResolveSurfResult {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: "not-found" };
  }
  const authority = decodeURIComponent(u.hostname || u.pathname || "");
  const path = u.pathname && u.pathname !== "" ? u.pathname : "/";
  const query: Record<string, string> = {};
  for (const [k, v] of u.searchParams) query[k] = v;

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
    path,
    query,
    pathWithQuery,
    canonicalUrl: "yore://" + pubkey + pathWithQuery,
    hostname: hostnameFor(pubkey) || null,
    authority,
  };
}

export interface SurfPageSuccess {
  kind: "success";
  hostname: string | null; // server-reported hostname, if any
  html: string;
  isHtml: boolean;
}
export interface SurfPageError {
  kind: "error";
  code: string;
  isSelf: boolean; // only meaningful for code === "EDISABLED"
}
export type SurfFetchResult = SurfPageSuccess | SurfPageError;

export async function fetchSurfPage(
  pubkey: string,
  path: string,
  query: Record<string, string>,
): Promise<SurfFetchResult> {
  try {
    const page = (await fetchPage(pubkey, path, query)) as PageResult | null;
    return {
      kind: "success",
      hostname: typeof page?.hostname === "string" ? page.hostname : null,
      html: typeof page?.body === "string" ? page.body : "",
      isHtml: isHtmlPath(page?.path || path),
    };
  } catch (e) {
    const code = (e as NetError)?.code || "";
    return { kind: "error", code, isSelf: code === "EDISABLED" ? isSelfPubkey(pubkey) : false };
  }
}

// POST sends the fields in the request body and re-renders the same page in
// place — the URL never changes and carries no data, so a reload is a plain
// GET (no body) that can't repeat the mutation. The script reads the body
// via Req.post("…").
export async function submitSurfPost(
  pubkey: string,
  path: string,
  fields: Record<string, string>,
): Promise<SurfFetchResult> {
  try {
    const page = (await fetchPost(pubkey, path, fields)) as PageResult | null;
    return {
      kind: "success",
      hostname: typeof page?.hostname === "string" ? page.hostname : null,
      html: typeof page?.body === "string" ? page.body : "",
      isHtml: isHtmlPath(page?.path || path),
    };
  } catch (e) {
    const code = (e as NetError)?.code || "";
    return { kind: "error", code, isSelf: code === "EDISABLED" ? isSelfPubkey(pubkey) : false };
  }
}

// ── Message screen HTML templates ───────────────────────────────────────

// GET-form navigation: rebuild the current page URL with the submitted
// fields as its query string (a safe, bookmarkable read — script sees them
// via Req.query(...)). Returns null when the base URL doesn't parse.
export function buildGetFormUrl(currentUrl: string, fields: Record<string, string>): string | null {
  let u: URL;
  try {
    u = new URL(currentUrl);
  } catch {
    return null;
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.set(k, v);
  u.search = params.toString();
  return u.href;
}

export function blankDoc(): string {
  return messageDoc(
    "The in-world web",
    "Pick a server from the sidebar to visit it, type a computer name in the address bar, or open your own site under <b>My Site</b>.",
  );
}

/**
 * Internal chrome page for toggling experimental Surf features.
 * Built as its own document (not messageDoc's single `<p>`) so flag rows,
 * links, and status are unmistakable in screenshots and at a glance.
 */
export function aboutFlagsDoc(geckoOn: boolean): string {
  const state = geckoOn ? "ON" : "OFF";
  const stateColor = geckoOn ? "#1a7f37" : "#8a5010";
  const toggleHref = geckoOn ? "about:flags?gecko=0" : "about:flags?gecko=1";
  const toggleLabel = geckoOn ? "Disable" : "Enable";
  // Same token-literal constraint as messageDoc (srcdoc iframe, no :root
  // vars) — except the font, which comes from the linked sheets as there.
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/tokens.css">
<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/fonts.css">
<style>
  body {
    font-family: var(--font-mono);
    padding: 28px 36px 40px;
    color: rgb(40 60 120 / 0.9);
    background: #f2f6fa;
    line-height: 1.5;
    max-width: 720px;
    margin: 0;
  }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 8px; }
  .lede { margin: 0 0 22px; opacity: 0.8; font-size: 14px; }
  .flag {
    border: 1px solid rgb(40 70 140 / 0.25);
    background: #fff;
    border-radius: 6px;
    padding: 14px 16px;
    margin: 0 0 14px;
  }
  .flag-head {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    margin: 0 0 8px;
  }
  .flag-name { font-weight: 600; font-size: 15px; }
  .flag-state {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: ${stateColor};
    border: 1px solid ${stateColor};
    border-radius: 999px;
    padding: 1px 10px;
  }
  .flag-desc { margin: 0 0 12px; font-size: 13px; opacity: 0.85; }
  a.flag-toggle {
    display: inline-block;
    padding: 6px 14px;
    border-radius: 4px;
    background: rgb(40 70 140 / 0.12);
    color: rgb(40 70 140);
    text-decoration: none;
    font-weight: 600;
    font-size: 13px;
    border: 1px solid rgb(40 70 140 / 0.35);
  }
  a.flag-toggle:hover { background: rgb(40 70 140 / 0.2); }
  code { background: rgb(40 70 140 / 0.08); padding: 1px 5px; border-radius: 2px; }
  .gaps { margin: 16px 0 0; font-size: 12px; opacity: 0.65; }
  @media (prefers-color-scheme: dark) {
    body { color: rgb(180 215 255 / 0.9); background: #151e2c; }
    .flag { background: #1a2436; border-color: rgb(120 180 255 / 0.25); }
    a.flag-toggle {
      background: rgb(120 180 255 / 0.15);
      color: rgb(180 215 255);
      border-color: rgb(120 180 255 / 0.4);
    }
    code { background: rgb(120 180 255 / 0.12); }
  }
</style></head><body>
  <h1>about:flags</h1>
  <p class="lede">Experimental features for this Surf window (and every Surf window — the flag is global).</p>
  <section class="flag" id="flag-gecko">
    <div class="flag-head">
      <span class="flag-name">Gecko engine mode</span>
      <span class="flag-state">${state}</span>
    </div>
    <p class="flag-desc">
      When on, <code>yore://</code>, <code>file://</code>, and real <code>http(s)://</code> pages
      render in Firefox's engine (compiled to WebAssembly) instead of the sandboxed iframe.
      Pages can run JavaScript inside the engine; they are isolated from the desktop
      (pixels + strings only) but reach the network through YoreNet (and the internet if
      the uplink is consented in Settings → Network). This exposure already exists for
      guest VMs; Surf joins it when the flag is on.
    </p>
    <a class="flag-toggle" href="${toggleHref}">${toggleLabel}</a>
  </section>
  <p class="gaps">Known gaps: downloads, <code>window.open</code> return value, cert-error UX, touch input,
    spellcheck suggestions on the context menu, one ~150&nbsp;MB engine per flagged window, no persistent cookies yet.
    Right-click uses a Yore menu; <code>&lt;select&gt;</code> popups are Gecko-painted in a Yore popup window (disc v5+).</p>
</body></html>`;
}

// COLOR LITERALS — MUST stay in sync with sdk/platform/renderer/dom/styles/tokens.css (the source of
// truth). This doc renders inside a sandboxed retained WebView document: a
// separate document, so the desktop's :root custom properties (--c-fg,
// --c-accent, --bg-window) do NOT inherit into it and `var(...)` would
// resolve to nothing. And this module is headless-importable (no DOM), so it
// can't read the live values via getComputedStyle either. Hence the inlined
// light/dark values below, paired token-for-token:
//   light: --c-fg 40 60 120 · --c-accent 40 70 140  · --bg-window #f2f6fa
//   dark:  --c-fg 180 215 255 · --c-accent 120 180 255 · --bg-window #151e2c
// If tokens.css changes, update BOTH blocks here.
export function messageDoc(heading: string, html: string): string {
  // tokens.css defines the --c-*/--bg-scroll-track custom properties that
  // SCROLLBAR_CSS needs (the body/code colors below stay inlined per the
  // note above, but the shared scrollbar rules can't inline their tokens).
  // tokens.css is still linked (a fetchable file — its custom properties
  // aren't embeddable text); the scrollbar rules are embedded inline
  // instead — sdk/platform/renderer/dom/styles/scrollbar.css no longer exists as a fetchable file
  // (js/base-sheet.js's SCROLLBAR_CSS is the sole surviving copy, shared
  // with wrapMarkdownHtml/quick-look's injectQuickLookChrome). Together
  // they give these status pages the same custom scrollbar as real content.
  return `<!doctype html><html><head><meta charset="utf-8">
    <link rel="stylesheet" href="sdk/platform/renderer/dom/styles/tokens.css">
    <link rel="stylesheet" href="sdk/platform/renderer/dom/styles/fonts.css">
    <style>${SCROLLBAR_CSS}</style>
    <style>
    body { font-family: var(--font-mono); padding: 32px 40px; color: rgb(40 60 120 / 0.75); background: #f2f6fa; line-height: 1.5; max-width: 640px; }
    h2 { font-weight: 600; margin: 0 0 12px; }
    code { background: rgb(40 70 140 / 0.08); padding: 2px 6px; border-radius: 2px; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.85); background: #151e2c; }
      code { background: rgb(120 180 255 / 0.12); }
    }
  </style></head><body><h2>${heading}</h2><p>${html}</p></body></html>`;
}

export { escapeHtml };
