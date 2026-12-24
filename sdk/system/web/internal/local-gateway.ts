// local-gateway.ts — serve VFS content to Surf at two reserved hosts, by the same
// Host-header routing as the net-web peer proxy (sdk/lib/gecko/url.ts):
//
//   http://local.<zone>/<vfs-path>  any file
//   http://site.<zone>/<vfs-path>   the user's own site and nothing else
//
// Each sends a page that belongs to the other there, so a file:// address leads
// to the right one.
//
// The scripts in a page (Wren) run here, before the engine gets the document,
// and only in pages of the user's own site: any other page is a file somebody
// opened, a download say, and a script in it could write the site's Store. It
// opens as it is.
//
// The same goes for JavaScript. To the engine a host is one site, so a page's
// script could read any other file there. At `local.` each page has an origin of
// its own (LOCAL_PAGE_CSP), and what its scripts then ask for is refused. The
// pages of the user's own site share the origin of `site.`, where a script reads
// the site and no file beside it.

import { resolveAlias, stat as vfsStat, list as vfsList, readBlob } from "../../files.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { isOfOwnSite } from "../config.ts";
import { LOCAL_PAGE_CSP, renderWebDocument, WEB_ASSET_ROOT } from "../document.ts";
import { isPage } from "../pages.ts";
import { KIND_GET, KIND_POST } from "../protocol.ts";
import { hasScript, renderPage } from "../render.ts";
import { logRequest } from "../request-log.ts";
import {
  answersLocalRequest,
  isOwnSiteHost,
  otherLocalHost,
  renderNoFolderPage,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";
import { verifyPost, type PostSignature } from "../post-signature.ts";
import { webDocumentHost } from "../../../platform/web-document-host.ts";

export {
  matchLocalFileHost,
  vfsPathFromRequestPath,
  answersLocalRequest,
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
  /** The query as it was written: it is sent on as it is. */
  search?: string;
  post?: Record<string, string>;
  auth?: PostSignature;
  /** The Host header that matched this gateway (`local.<zone>` or
   *  `site.<zone>`) — the expected same-origin target for `origin`/`referer`
   *  below. */
  host: string;
  origin?: string;
  referer?: string;
}): Promise<LocalFileResponse> {
  const method = opts.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return { status: 405, body: "Method Not Allowed" };
  }
  if (!answersLocalRequest(opts.host, { ...opts, method })) {
    return { status: 403, body: "Forbidden" };
  }

  if (opts.path.startsWith(WEB_ASSET_ROOT)) {
    const asset = await webDocumentHost().serveAsset(opts.path, method);
    if (opts.origin !== "null") return asset;
    return { ...asset, headers: { ...asset.headers, "access-control-allow-origin": "null" } };
  }

  const vfsPath = vfsPathFromRequestPath(opts.path);
  const atSite = isOwnSiteHost(opts.host);
  const sendTo = (host: string, path: string): LocalFileResponse => {
    const address = path.split("/").map(encodeURIComponent).join("/");
    const location = `//${host}${address}${opts.search ? `?${opts.search}` : ""}`;
    return { status: 307, headers: { location }, body: "" };
  };
  /** The other host, where `path` is. */
  const elsewhere = (path: string): LocalFileResponse =>
    method === "POST"
      ? { status: 403, body: "Forbidden" }
      : sendTo(otherLocalHost(opts.host), path);
  // Not looked up, and nothing is said of it here. What a page can show, the
  // other host answers, so it can still tell that such a file is there.
  if (atSite && !isOfOwnSite(`${vfsPath}/`)) return elsewhere(vfsPath);
  let entry: FileEntry | null = null;
  try {
    entry = ((await resolveAlias(vfsPath)) ?? (await vfsStat(vfsPath))) as FileEntry | null;
  } catch {
    entry = null;
  }

  const folder = entry?.type === "folder";
  if (folder) {
    const home = await resolveLocalHome(vfsPath);
    if (home) entry = home;
  }

  if (!entry) {
    return { status: 404, body: "Not Found" };
  }
  // Only a folder has a slash after its name: who may ask for one is told by
  // that (mayReadFile in sdk/lib/webkit).
  if (opts.path.endsWith("/") && !folder) return { status: 404, body: "Not Found" };

  // An alias leads to where its file is.
  const filePath = entry.path || vfsPath;
  if (isOfOwnSite(filePath) !== atSite) return elsewhere(filePath);
  // What a folder's page names is in the folder: its address ends with a slash.
  if (folder && entry.type !== "folder" && method !== "POST" && !opts.path.endsWith("/"))
    return sendTo(opts.host, `${vfsPath}/`);

  // A folder with no home page. Not its bytes (Surf offered to save the
  // folder record), and not a listing: nothing the gateway sees tells a
  // user's navigation from a local page's script, and a listing would let
  // any local page enumerate the disk.
  if (entry.type === "folder") {
    if (method === "POST") return { status: 405, body: "Method Not Allowed" };
    return {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: method === "HEAD" ? "" : renderNoFolderPage(entry.path || vfsPath),
    };
  }

  if (isPage(entry)) {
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
      headers: {
        "content-type": mime,
        // A file is run as a script only where its name says it is one.
        "x-content-type-options": "nosniff",
        ...originOf(path, mime),
      },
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
  const own = isOfOwnSite(entry.path || opts.path);
  const runs = (page: string) => own && hasScript(page);
  let text = "";
  try {
    // Where it is not in the record it is in a file of its own, or on a
    // neighbor's computer.
    text =
      typeof entry.body === "string"
        ? entry.body
        : await (await readBlob(entry.path || opts.path)).text();
    // A whole document on a disk stays its own bytes: it may say that its
    // letters are not UTF-8.
    if (entry.type === "file" && looksLikeFullHtmlDocument(text) && !runs(text))
      return {
        status: 200,
        headers: { "content-type": "text/html", ...originOf(entry.path || opts.path, "text/html") },
        body:
          opts.method === "HEAD"
            ? ""
            : new Uint8Array(await (await readBlob(entry.path || opts.path)).arrayBuffer()),
      };
  } catch {
    return { status: 404, body: "Not Found" };
  }

  let body = text;
  // HEAD must not run Wren scripts — renderPage has real side effects
  // (Store.set, counters); a probe/crawler HEAD shouldn't trigger them.
  if (opts.method !== "HEAD" && runs(body)) {
    try {
      body = await renderPage(body, {
        path: opts.path,
        method: opts.method,
        query: opts.query,
        post: opts.post,
        signer: opts.signer,
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      logRequest({
        time: Date.now(),
        peer: "self",
        kind: opts.method === "POST" ? KIND_POST : KIND_GET,
        path: entry.path || opts.path,
        ok: false,
        error: `ERENDER: ${why}`,
        ms: 0,
      });
      return {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: `The script in this page did not run. ${why}.`,
      };
    }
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
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...originOf(entry.path || opts.path, "text/html"),
    },
    body: opts.method === "HEAD" ? "" : html,
  };
}

/** What gives a file its own origin when it is opened as a page. A PDF
 *  has no script of its own to hold: an engine shows it in its own viewer, or
 *  offers to save it. */
function originOf(path: string, mime: string): Record<string, string> {
  if (isOfOwnSite(path) || mime === "application/pdf") return {};
  return { "content-security-policy": LOCAL_PAGE_CSP };
}

function looksLikeFullHtmlDocument(text: string): boolean {
  return /^\s*<(!doctype\b|html\b)/i.test(text || "");
}

async function resolveLocalHome(folderPath: string): Promise<FileEntry | null> {
  let entries: FileEntry[] = [];
  try {
    entries = (await vfsList(folderPath)) as FileEntry[];
  } catch {
    return null;
  }
  const pages = entries.filter(isPage);
  const idx = pages.find((e) => /^index(\.\w+)?$/i.test(e.name || ""));
  const pick = idx ?? pages.at(0);
  if (!pick?.path) return null;
  try {
    return (await vfsStat(pick.path)) as FileEntry;
  } catch {
    return null;
  }
}
