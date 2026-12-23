// The addresses Surf shows (yore://name/page, file:///Documents/page.html) as
// the web engine loads them, and what those are answered with. The engine
// asks the app for both kinds; http(s) it loads itself.
//
// A YoreNet site's address in the engine is its key, so the cookies and
// storage of a site stay its own whatever name it goes by.
import type { EngineSurfaceLocation } from "../../gui/engines.ts";
import type { WebDocumentHost } from "../../platform/web-document-host.ts";
import type { WebAnswer, WebRequest } from "../../platform/native/linux/webkit/engine.ts";
import { WEB_ASSET_ROOT } from "../../system/web/document.ts";
import { answerLocalFile, answerPeerPage } from "../../system/web/internal/answers.ts";
import { vfsPathFromRequestPath } from "../../system/web/internal/local-gateway-host.ts";
import { systemWebPages } from "../../system/web/internal/system-pages.ts";
import { ensureNetworkForBrowse, hostnameFor, resolveHost } from "../../system/web.ts";
import * as web from "../../system/web.ts";

const FILE_SCHEME = "yore-file";
const FILE_ORIGIN = `${FILE_SCHEME}://local`;

/** The kinds of address the engine asks the app for. */
export const WEB_SCHEMES = [{ name: "yore" }, { name: FILE_SCHEME, local: true }] as const;

/** The address the engine loads for one Surf shows. */
export function engineAddress(url: string, pubkey?: string | null): string {
  const yore = /^yore:\/\/([^/?#]*)(.*)$/i.exec(url);
  if (yore)
    return `yore://${pubkey ?? yore[1] ?? ""}${yore[2]?.startsWith("/") ? "" : "/"}${yore[2] ?? ""}`;
  const file = /^file:\/\/(?:localhost)?\/*(.*)$/i.exec(url);
  return file ? `${FILE_ORIGIN}/${file[1] ?? ""}` : url;
}

/** The same, with a site's key where its name is known: for a page that is not
 *  sent on from one address to another. */
export function engineAddressByKey(url: string): string {
  const name = /^yore:\/\/([^/?#]*)/i.exec(url)?.[1];
  return engineAddress(url, name ? resolveHost(decoded(name)) : null);
}

/** The address Surf shows for one of the engine's. */
export function shownAddress(address: string): string {
  const place = placeOf(address);
  return place.url;
}

/** Where a page of the engine is. */
export function placeOf(address: string): EngineSurfaceLocation {
  let at: URL;
  try {
    at = new URL(address);
  } catch {
    return { kind: "other", url: address || "about:blank" };
  }
  const path = `${at.pathname || "/"}${at.search}${at.hash}`;
  switch (at.protocol) {
    case "http:":
    case "https:":
      return { kind: "http", url: address };
    case `${FILE_SCHEME}:`:
      return { kind: "file", url: `file://${path}`, path };
    case "yore:": {
      const authority = decoded(at.host);
      const pubkey = resolveHost(authority) ?? authority;
      const hostname = hostnameFor(pubkey) ?? authority;
      return { kind: "yore", url: `yore://${hostname}${path}`, hostname, path, pubkey };
    }
    default:
      return { kind: "other", url: address };
  }
}

/** Whether an address leads to this computer's files, as the engine writes it
 *  or as Surf does. Only a page of theirs may send the user to one. */
export function leadsToFiles(address: string): boolean {
  return new RegExp(`^\\s*(file|${FILE_SCHEME}):`, "i").test(address);
}

/** A host as it is written; whoever makes an address may write it wrong. */
function decoded(host: string): string {
  try {
    return decodeURIComponent(host);
  } catch {
    return host;
  }
}

const text = (status: number, body: string): WebAnswer => ({
  status,
  headers: { "content-type": "text/plain; charset=utf-8" },
  body,
});

/** Sends a page asked for by its site's name on to the site's key. */
function sendOn(address: string): WebAnswer {
  const to = address.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: `<!doctype html><meta http-equiv="refresh" content="0;url=${to}">`,
  };
}

/** The key of the site an address's host names. */
function siteOf(at: URL): string | null {
  const authority = decoded(at.host);
  return resolveHost(authority) ?? (/^[a-f0-9]{64}$/i.test(authority) ? authority : null);
}

/** Whether the page that sent `request` is of the site it is for. The engine
 *  says so, in headers no page can set: Origin on every form, Referer alone on
 *  what a page's script sends to its own site. One with neither is not. */
function fromItsOwnSite(request: WebRequest, to: URL): boolean {
  let from: URL;
  try {
    from = new URL(request.headers["origin"] ?? request.headers["referer"] ?? "");
  } catch {
    return false;
  }
  if (from.protocol !== to.protocol) return false;
  if (from.protocol !== "yore:") return from.host === to.host;
  const site = siteOf(from);
  return site !== null && site === siteOf(to) && site === siteAt(request.page);
}

/** The key of the site the page at `address` is of. */
function siteAt(address: string): string | null {
  return /^yore:/i.test(address) ? siteOf(new URL(address)) : null;
}

/** What pages are made of, by name. */
const PARTS =
  /\.(x?html?|md|markdown|css|m?js|svg|png|jpe?g|gif|webp|avif|bmp|ico|woff2?|ttf|otf|mp3|ogg|oga|opus|wav|m4a|flac|mp4|m4v|webm|ogv|vtt)$/i;

/** Whether the page that was opened at `page` gets the file or folder at
 *  `asked`: what is beside it or below, and elsewhere only what pages are made
 *  of, and folders (a slash at the end, which serveLocalFileRequest answers for
 *  nothing else); nothing hidden that it is not itself in. WebKit asks for a
 *  page's sake, and this is what holds should a page take over its process. */
export function mayReadFile(page: string, asked: string): boolean {
  const folder = vfsPathFromRequestPath(page.replace(/[^/]*$/, ""));
  const path = vfsPathFromRequestPath(asked);
  const beside = folder === "/" || path === folder || path.startsWith(`${folder}/`);
  const way = beside ? path.slice(folder.length) : path;
  if (/(^|\/)\./.test(way)) return false;
  return beside || asked.endsWith("/") || PARTS.test(path);
}

/** The status an address is refused with, whatever is there; null for one that
 *  is answered. */
export function refused(request: WebRequest): number | null {
  const at = new URL(request.address);
  const { method } = request;
  if (method !== "GET" && method !== "HEAD" && method !== "POST") return 405;
  if (at.pathname.startsWith(WEB_ASSET_ROOT)) return null;
  // A page that is no YoreNet site has nothing of one in it, not even a frame:
  // the site would learn who visits that page, and the user would not know.
  if (at.protocol === "yore:" && !request.next && !/^yore:/i.test(request.page)) return 403;
  if (at.protocol === `${FILE_SCHEME}:` && !request.next) {
    if (!request.page.startsWith(`${FILE_ORIGIN}/`)) return 403;
    if (!mayReadFile(new URL(request.page).pathname, at.pathname)) return 403;
  }
  // What is posted is signed as the user, so only the site itself may.
  return method === "POST" && !fromItsOwnSite(request, at) ? 403 : null;
}

/** Answers what the engine asks for. `documents` gives pages their chrome;
 *  `read` reads a file that comes with the app. */
export async function answerAddress(
  request: WebRequest,
  documents: WebDocumentHost,
  read: (path: string) => Promise<Uint8Array>,
): Promise<WebAnswer> {
  const status = refused(request);
  if (status) return text(status, status === 405 ? "Method Not Allowed" : "Forbidden");
  const at = new URL(request.address);
  const { method } = request;
  const asked = {
    path: at.pathname || "/",
    method,
    query: Object.fromEntries(at.searchParams),
    body: request.body,
  };
  if (asked.path.startsWith(WEB_ASSET_ROOT)) return documents.serveAsset(asked.path, method);
  if (at.protocol === `${FILE_SCHEME}:`) {
    // The system's own pages, which are no files of the disk's.
    const own = systemWebPages().find((page) => encodeURI(page.path ?? "") === asked.path);
    const file = own?.file;
    if (!file) {
      // The policy is for engines to which all files are one site. To WebKit
      // each is apart as it is, and one with that policy has nothing beside it.
      const { headers, ...answer } = await answerLocalFile(asked);
      const { "content-security-policy": _, ...rest } = headers ?? {};
      return { ...answer, headers: rest };
    }
    if (method === "POST") return text(405, "Method Not Allowed");
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: await read(file),
    };
  }

  ensureNetworkForBrowse();
  const key = siteOf(at);
  if (!key) return text(503, "This YoreNet site is offline or unknown.");
  if (key !== decoded(at.host) && method !== "POST")
    return sendOn(`yore://${key}${at.pathname || "/"}${at.search}${at.hash}`);
  return answerPeerPage(web, key, asked, (html) => documents.prepare(html), true);
}
