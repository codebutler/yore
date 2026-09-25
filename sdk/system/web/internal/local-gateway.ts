// local-gateway.ts — serve VFS content at http://local.<zone>/<vfs-path>
// for Surf's Gecko mode (#875). Same Host-header routing as the net-web
// peer proxy; reserved label `local` (see js/gecko/url.ts LOCAL_FILE_HOST).
//
// Semantic shift vs Surf's legacy file:// iframe path: `<?wren ?>` blocks
// run host-side at serve time (via renderPage), matching yore:// — so the
// engine receives rendered HTML, never script source.

import {
  resolveAlias,
  stat as vfsStat,
  list as vfsList,
  readBlob,
} from "../../sdk/system/files.ts";
import { mimeForName } from "../../sdk/system/files/internal/mime.ts";
import { isHtmlPath, wrapPageDoc } from "../markdown.ts";
import { hasScript, renderPage } from "./render.ts";
import { isSameLocalOrigin, vfsPathFromRequestPath } from "./local-gateway-host.ts";

export {
  matchLocalFileHost,
  vfsPathFromRequestPath,
  isSameLocalOrigin,
  LOCAL_FILE_LABEL,
} from "./local-gateway-host.ts";

export interface LocalFileResponse {
  status: number;
  headers?: Record<string, string>;
  body: string | Uint8Array;
}

type VfsEntry = {
  type?: string;
  path?: string;
  name?: string;
  title?: string;
  body?: unknown;
  file?: string;
};

/**
 * Serve one local-file request. GET/HEAD only for assets; GET/HEAD/POST for
 * pages (POST carries form fields into renderPage).
 */
export async function serveLocalFileRequest(opts: {
  path: string;
  method: string;
  query?: Record<string, string>;
  post?: Record<string, string>;
  /** The Host header that matched this gateway (`local.<zone>`) — the
   *  expected same-origin target for `origin`/`referer` below. */
  host?: string;
  origin?: string;
  referer?: string;
}): Promise<LocalFileResponse> {
  const method = opts.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return { status: 405, body: "Method Not Allowed" };
  }
  if (
    opts.host &&
    (!isSameLocalOrigin(opts.host, opts.origin) || !isSameLocalOrigin(opts.host, opts.referer))
  ) {
    return { status: 403, body: "Forbidden" };
  }

  const vfsPath = vfsPathFromRequestPath(opts.path);
  let entry: VfsEntry | null = null;
  try {
    entry = ((await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath))) as VfsEntry | null;
  } catch {
    entry = null;
  }

  if (entry && entry.type === "folder") {
    const home = await resolveLocalHome(vfsPath);
    if (home) entry = home;
  }

  if (!entry) {
    return { status: 404, body: "Not Found" };
  }

  if (entry.type === "webpage" || entry.type === "note") {
    return await servePage(entry, {
      method,
      path: vfsPath,
      query: opts.query || {},
      post: opts.post || {},
    });
  }

  // Generic file / image / etc. — bytes via readBlob.
  if (method === "POST") {
    return { status: 405, body: "Method Not Allowed" };
  }
  try {
    const path = entry.path || vfsPath;
    const blob = await readBlob(path);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mime = mimeForName(entry.name || path) || blob.type || "application/octet-stream";
    return {
      status: 200,
      headers: { "content-type": mime },
      body: method === "HEAD" ? new Uint8Array(0) : bytes,
    };
  } catch {
    return { status: 404, body: "Not Found" };
  }
}

async function servePage(
  entry: VfsEntry,
  opts: {
    method: string;
    path: string;
    query: Record<string, string>;
    post: Record<string, string>;
  },
): Promise<LocalFileResponse> {
  let text = "";
  if (typeof entry.body === "string") {
    text = entry.body;
  } else if (entry.file) {
    try {
      const res = await fetch(entry.file);
      if (!res.ok) return { status: 404, body: "Not Found" };
      text = await res.text();
    } catch {
      return { status: 404, body: "Not Found" };
    }
  }

  const htmlPath = isHtmlPath(entry.path || entry.name || opts.path);
  let body = text;
  // HEAD must not run Wren scripts — renderPage has real side effects
  // (Store.set, counters); a probe/crawler HEAD shouldn't trigger them.
  if (opts.method !== "HEAD" && hasScript(body)) {
    body = await renderPage(body, {
      path: opts.path,
      method: opts.method,
      query: opts.query,
      post: opts.post,
    });
  }
  // Full HTML documents (or .html pages) must NOT go through wrapPageDoc —
  // that injects MARKDOWN_CSS (`body { background: #f2f6fa; … }`) and nests
  // the author document inside `.md-doc`, which washes out engine-rendered
  // pages under Surf's Gecko mode (#875). Markdown notes still get the chrome.
  let html: string;
  if (htmlPath || looksLikeFullHtmlDocument(body)) {
    html = looksLikeFullHtmlDocument(body)
      ? body
      : `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
  } else {
    html = wrapPageDoc(body, { html: false });
  }
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: opts.method === "HEAD" ? "" : html,
  };
}

function looksLikeFullHtmlDocument(text: string): boolean {
  return /^\s*<(!doctype\b|html\b)/i.test(String(text || ""));
}

async function resolveLocalHome(folderPath: string): Promise<VfsEntry | null> {
  let entries: VfsEntry[] = [];
  try {
    entries = (await vfsList(folderPath)) as VfsEntry[];
  } catch {
    return null;
  }
  const pages = entries.filter((e) => e.type === "webpage" || e.type === "note");
  const idx = pages.find((e) => /^index(\.\w+)?$/i.test(e.name || ""));
  const pick = idx || pages[0];
  if (!pick?.path) return null;
  try {
    return (await vfsStat(pick.path)) as VfsEntry;
  } catch {
    return null;
  }
}
