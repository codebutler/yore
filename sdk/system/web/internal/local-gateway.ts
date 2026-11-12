// local-gateway.ts — serve VFS content at http://local.<zone>/<vfs-path>
// for Surf. Same Host-header routing as the net-web
// peer proxy; reserved label `local` (see sdk/lib/gecko/url.ts LOCAL_FILE_HOST).
//
// Wren runs host-side before Gecko receives the rendered document.

import { resolveAlias, stat as vfsStat, list as vfsList, readBlob } from "../../files.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { renderWebDocument, WEB_ASSET_ROOT } from "../document.ts";
import { hasScript, renderPage } from "../render.ts";
import {
  isSameLocalOrigin,
  renderFolderIndex,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";
import { verifyPost, type PostSignature } from "../post-signature.ts";
import { webDocumentHost } from "../../../platform/web-document-host.ts";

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

type FileEntry = {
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
  auth?: PostSignature;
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

  if (opts.path.startsWith(WEB_ASSET_ROOT)) {
    return webDocumentHost().serveAsset(opts.path, method);
  }

  const vfsPath = vfsPathFromRequestPath(opts.path);
  let entry: FileEntry | null = null;
  try {
    entry = ((await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath))) as FileEntry | null;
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

  // A folder with no home page: an index of what it holds. Only for a
  // navigation the user made (no referrer: a typed address or a crumb) or
  // one from another index. A local page's script may read a file it can
  // name, but it does not get to list folders.
  if (entry.type === "folder") {
    if (method === "POST") return { status: 405, body: "Method Not Allowed" };
    if (opts.referer && !(await isFolderIndex(opts.referer))) {
      return { status: 403, body: "Forbidden" };
    }
    let children: FileEntry[] = [];
    try {
      children = (await vfsList(entry.path || vfsPath)) as FileEntry[];
    } catch {
      return { status: 404, body: "Not Found" };
    }
    const html = renderFolderIndex(
      entry.path || vfsPath,
      children
        .filter((child) => child.name)
        .map((child) => ({ name: child.name!, folder: child.type === "folder" })),
    );
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: method === "HEAD" ? "" : html,
    };
  }

  if (entry.type === "webpage" || entry.type === "note") {
    const signer =
      method === "POST"
        ? await verifyPost(
            (await (await import("../config.ts")).getWebIdentity()).pubkey,
            opts.path,
            opts.query || {},
            opts.post || {},
            opts.auth,
          )
        : null;
    if (method === "POST" && !signer) return { status: 403, body: "Invalid POST signature" };
    return await servePage(entry, {
      method,
      path: vfsPath,
      query: opts.query || {},
      post: opts.post || {},
      signer,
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
  entry: FileEntry,
  opts: {
    method: string;
    path: string;
    query: Record<string, string>;
    post: Record<string, string>;
    signer: PostSignature | null;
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

  let body = text;
  // HEAD must not run Wren scripts — renderPage has real side effects
  // (Store.set, counters); a probe/crawler HEAD shouldn't trigger them.
  if (opts.method !== "HEAD" && hasScript(body)) {
    body = await renderPage(body, {
      path: opts.path,
      method: opts.method,
      query: opts.query,
      post: opts.post,
      signer: opts.signer,
    });
  }
  // Use the shared document wrapper and gateway fonts for Markdown. Preserve
  // full authored HTML, including local JavaScript (unlike published pages).
  const html = looksLikeFullHtmlDocument(body)
    ? body
    : renderWebDocument(
        body,
        entry.path || entry.name || opts.path,
        entry.title || entry.name || opts.path,
      );
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: opts.method === "HEAD" ? "" : html,
  };
}

function looksLikeFullHtmlDocument(text: string): boolean {
  return /^\s*<(!doctype\b|html\b)/i.test(String(text || ""));
}

/** Whether `referer` names a page the gateway serves as a folder index. */
async function isFolderIndex(referer: string): Promise<boolean> {
  let path: string;
  try {
    path = vfsPathFromRequestPath(new URL(referer).pathname);
  } catch {
    return false;
  }
  const entry = (await vfsStat(path).catch(() => null)) as FileEntry | null;
  return !!entry && entry.type === "folder" && !(await resolveLocalHome(path));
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
  if (!pick?.path) return null;
  try {
    return (await vfsStat(pick.path)) as FileEntry;
  } catch {
    return null;
  }
}
