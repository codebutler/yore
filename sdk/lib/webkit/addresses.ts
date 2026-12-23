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
    return { kind: "unknown", url: address };
  }
  const path = `${at.pathname || "/"}${at.search}${at.hash}`;
  switch (at.protocol) {
    case "http:":
    case "https:":
      return { kind: "http", url: address };
    case `${FILE_SCHEME}:`:
      return { kind: "file", url: `file://${path}`, path };
    case "yore:": {
      const authority = decodeURIComponent(at.host);
      const pubkey = resolveHost(authority) ?? authority;
      const hostname = hostnameFor(pubkey) ?? authority;
      return { kind: "yore", url: `yore://${hostname}${path}`, hostname, path, pubkey };
    }
    default:
      return { kind: "unknown", url: address };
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

/** Answers what the engine asks for. `documents` gives pages their chrome;
 *  `read` reads a file that comes with the app. */
export async function answerAddress(
  request: WebRequest,
  documents: WebDocumentHost,
  read: (path: string) => Promise<Uint8Array>,
): Promise<WebAnswer> {
  const at = new URL(request.address);
  const { method } = request;
  if (method !== "GET" && method !== "HEAD" && method !== "POST")
    return text(405, "Method Not Allowed");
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
    if (!file) return answerLocalFile(asked);
    if (method === "POST") return text(405, "Method Not Allowed");
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: await read(file),
    };
  }

  const authority = decodeURIComponent(at.host);
  ensureNetworkForBrowse();
  const key = resolveHost(authority) ?? (/^[a-f0-9]{64}$/i.test(authority) ? authority : null);
  if (!key) return text(503, "This YoreNet site is offline or unknown.");
  if (key !== authority && method !== "POST")
    return sendOn(`yore://${key}${at.pathname || "/"}${at.search}${at.hash}`);
  return answerPeerPage(web, key, asked, (html) => documents.prepare(html));
}
