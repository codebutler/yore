// The addresses Surf shows (yore://name/page, file:///Documents/page.html) as
// the web engine loads them, and what those are answered with. The engine
// asks the app for both kinds; http(s) it loads itself.
//
// A YoreNet site's address in the engine is its key, so the cookies and
// storage of a site stay its own whatever name it goes by.
import type { EngineSurfaceLocation } from "../../gui/engines.ts";
import type { WebAssetResponse, WebDocumentHost } from "../../platform/web-document-host.ts";
import type { WebAnswer, WebRequest } from "../../platform/native/linux/webkit/engine.ts";
import { WEB_ASSET_ROOT } from "../../system/web/document.ts";
import {
  answerLocalFile,
  answerPeerPage,
  type PageRequest,
} from "../../system/web/internal/answers.ts";
import { isOfOwnSite } from "../../system/web/config.ts";
import {
  LOCAL_FILE_LABEL,
  OWN_SITE_LABEL,
  vfsPathFromRequestPath,
} from "../../system/web/internal/local-gateway-host.ts";
import { systemWebPages } from "../../system/web/internal/system-pages.ts";
import { resolveAlias, stat } from "../../system/files.ts";
import { ensureNetworkForBrowse, hostnameFor, resolveHost } from "../../system/web.ts";
import * as web from "../../system/web.ts";

const FILE_SCHEME = "yore-file";
/** A file's address has one of the gateway's two hosts (local-gateway.ts): the
 *  user's own site has one to itself, since what a page keeps goes by the host. */
const FILE_HOSTS: readonly string[] = [LOCAL_FILE_LABEL, OWN_SITE_LABEL];
/** What the gateway's hosts are names in; WebKit's have none. */
const ZONE = "yore";

/** The kinds of address the engine asks the app for. */
export const WEB_SCHEMES = [{ name: "yore" }, { name: FILE_SCHEME, local: true }] as const;

/** The address the engine loads for one Surf shows. */
export function engineAddress(url: string, pubkey?: string | null): string {
  const yore = /^yore:\/\/([^/?#]*)(.*)$/i.exec(url);
  if (yore)
    return `yore://${pubkey ?? yore[1] ?? ""}${yore[2]?.startsWith("/") ? "" : "/"}${yore[2] ?? ""}`;
  const file = /^file:\/\/(?:localhost)?\/*(.*)$/i.exec(url);
  if (!file) return url;
  const path = `/${file[1] ?? ""}`;
  const own = isOfOwnSite(`${vfsPathFromRequestPath(path.replace(/[?#].*$/, ""))}/`);
  return `${FILE_SCHEME}://${own ? OWN_SITE_LABEL : LOCAL_FILE_LABEL}${path}`;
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

/** Whether the engine's address is of a file here. */
function isFile({ protocol, host }: URL): boolean {
  return protocol === `${FILE_SCHEME}:` && FILE_HOSTS.includes(host);
}

/** The file the page at `address` is, null when it is none. */
function fileAt(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const at = new URL(address);
  return isFile(at) ? at.pathname : null;
}

/** Whether the page at `address` is of the user's own site. */
function isPageOfOwnSite(address: string): boolean {
  const page = fileAt(address);
  return page !== null && isOfOwnSite(`${vfsPathFromRequestPath(page)}/`);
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

/** Sends a page on to another address: one asked for by its site's name to the
 *  site's key, a file to the host it is at. */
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
  if (from.protocol !== "yore:")
    return from.host === to.host && (to.host !== OWN_SITE_LABEL || isPageOfOwnSite(request.page));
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

/** The request as one of the folder's, where its page is a folder that was
 *  opened by its address without the slash: its page is in the folder, and what
 *  is beside that is none of the page's (mayReadFile). */
async function fromItsFolder(request: WebRequest): Promise<WebRequest> {
  const page = fileAt(request.page);
  if (request.next || page === null || page.endsWith("/")) return request;
  const path = vfsPathFromRequestPath(page);
  const entry =
    (await resolveAlias(path).catch(() => null)) ?? (await stat(path).catch(() => null));
  if (entry?.type !== "folder") return request;
  const at = new URL(request.page);
  at.pathname = `${page}/`;
  return { ...request, page: at.href };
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
  if (at.protocol === `${FILE_SCHEME}:`) {
    const page = fileAt(request.page);
    if (!isFile(at)) return 403;
    if (!request.next && (page === null || !mayReadFile(page, at.pathname))) return 403;
  }
  // What is posted is signed as the user, so only the site itself may.
  return method === "POST" && !fromItsOwnSite(request, at) ? 403 : null;
}

/** A file, from the host it is at. The other one sends it there, and a folder
 *  to its address with a slash; WebKit follows that for no answer of the app's,
 *  so a page is sent on in its own words and what is in one is answered as it is. */
async function answerFile(
  at: URL,
  asked: PageRequest,
  { next, page }: WebRequest,
): Promise<WebAssetResponse> {
  const ask = (host: string, more: Partial<PageRequest> = {}) => {
    const name = `${host}.${ZONE}`;
    // Who may post is known by here (refused).
    const origin = asked.method === "POST" ? `http://${name}` : undefined;
    return answerLocalFile({ ...asked, ...more, host: name, origin });
  };
  const answer = await ask(at.host);
  const location = answer.headers?.["location"];
  if (location === undefined) {
    const { headers, ...rest } = withoutPolicy(answer);
    // To WebKit each file is a site of its own; the pages of the user's site are
    // one, and what is in it is theirs to read.
    const own = at.host === OWN_SITE_LABEL && isPageOfOwnSite(page);
    return {
      ...rest,
      headers: own
        ? { ...headers, "access-control-allow-origin": `${FILE_SCHEME}://${OWN_SITE_LABEL}` }
        : { ...headers },
    };
  }
  const to = new URL(location, "http://local");
  const other = to.host.startsWith(`${OWN_SITE_LABEL}.`) ? OWN_SITE_LABEL : LOCAL_FILE_LABEL;
  let path = to.pathname;
  // A folder is asked for as one (mayReadFile).
  const same = vfsPathFromRequestPath(path) === vfsPathFromRequestPath(asked.path);
  if (same && asked.path.endsWith("/") && !path.endsWith("/")) path += "/";
  const sent = `${FILE_SCHEME}://${other}${path}${at.search}${at.hash}`;
  if (next) return sendOn(sent);
  const { headers } = await ask(other, { path, method: "HEAD" });
  if (headers?.["content-type"]?.startsWith("text/html")) return sendOn(sent);
  // A drawing can be a page in a frame: with the policy it has nothing of this
  // host's. A picture, a style or a script is none the less for it.
  return ask(other, { path });
}

/** The policy is for engines to which all files of a host are one site. To
 *  WebKit each is apart as it is, and one with it has nothing beside it. */
function withoutPolicy({ headers, ...answer }: WebAssetResponse): WebAssetResponse {
  const { "content-security-policy": _, ...rest } = headers ?? {};
  return { ...answer, headers: rest };
}

/** Answers what the engine asks for. `documents` gives pages their chrome;
 *  `read` reads a file that comes with the app. */
export async function answerAddress(
  asking: WebRequest,
  documents: WebDocumentHost,
  read: (path: string) => Promise<Uint8Array>,
): Promise<WebAnswer> {
  const request = leadsToFiles(asking.address) ? await fromItsFolder(asking) : asking;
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
    if (!file) return answerFile(at, asked, request);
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
