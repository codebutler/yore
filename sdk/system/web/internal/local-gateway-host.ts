// local-gateway-host.ts — pure Host/path helpers for the file:// gateway.
// Leaf module (bun-safe): no VFS, no Wren, no DOM.

import { stripHostPort } from "./directory-page.ts";

/** Every file, each with an origin of its own when it is opened as a page. */
export const LOCAL_FILE_LABEL = "local";
/** The user's own site and nothing else: one origin for its pages. */
export const OWN_SITE_LABEL = "site";

/** Return the matched DNS zone when Host is `local.<zone>` or `site.<zone>`, else null. */
export function matchLocalFileHost(
  hostHeader: string | undefined,
  zones: readonly string[],
): string | null {
  if (!hostHeader) return null;
  const host = stripHostPort(hostHeader).toLowerCase();
  for (const zone of zones) {
    const z = (zone || "").trim().toLowerCase().replace(/\.$/, "");
    if (!z) continue;
    if (host === `${LOCAL_FILE_LABEL}.${z}` || host === `${OWN_SITE_LABEL}.${z}`) return z;
  }
  return null;
}

/** Whether a host of the gateway is the one for the user's own site. */
export function isOwnSiteHost(host: string): boolean {
  return host.toLowerCase().startsWith(`${OWN_SITE_LABEL}.`);
}

/** The gateway's other host: of the files for the site's, and the reverse. */
export function otherLocalHost(host: string): string {
  return `${isOwnSiteHost(host) ? LOCAL_FILE_LABEL : OWN_SITE_LABEL}${host.slice(host.indexOf("."))}`;
}

/**
 * Normalize the HTTP path to an absolute VFS path — collapses `//` and
 * resolves `..` segments (popping the preceding segment, clamped at root).
 * This does NOT scope the result to any subtree: `local.<zone>` intentionally
 * serves the whole VFS namespace (mirroring real file:// browsing), and which
 * paths `site.<zone>` has is decided on the result (local-gateway.ts). Access
 * control (who may reach a host at all) is `answersLocalRequest` below, not
 * path shape.
 */
export function vfsPathFromRequestPath(path: string): string {
  let p = path || "/";
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep raw */
  }
  if (!p.startsWith("/")) p = "/" + p;
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return "/" + parts.join("/");
}

/**
 * True if a same-origin-relevant request header (`Origin` or `Referer`), when
 * PRESENT, names this local gateway host itself. Absence is allowed — a real
 * top-level navigation (the user typing/selecting a `file://` URL, which is
 * how Surf drives this) carries neither header, same as address-bar entry in
 * a real browser.
 *
 * Mapping `file://` to a plain `http://local.<zone>/…` origin (#875) loses
 * Gecko's native file-scheme isolation: to the engine's own security model
 * this now looks like an ordinary web origin, so arbitrary content loaded
 * elsewhere (another engine origin, real internet content once the flag is
 * on) could otherwise navigate or fetch straight into it and read/exfiltrate
 * local VFS content. The gateway enforces the isolation itself: reject a
 * request whose Origin/Referer names a DIFFERENT origin; allow one with no
 * such header, or one that already IS this origin (same-origin subresource
 * fetches from content this gateway itself served).
 */
export function isSameLocalOrigin(expectedHost: string, headerValue: string | undefined): boolean {
  if (!headerValue) return true;
  let host: string;
  try {
    host = stripHostPort(new URL(headerValue).host);
  } catch {
    return false;
  }
  return host === stripHostPort(expectedHost).toLowerCase();
}

/** Yore's own fonts, which a page's stylesheet asks for with the page's origin. */
const YORE_FONT = /^\/\.yore\/fonts(\.css$|\/[^/]+$)/;

/**
 * Whether this gateway answers a request, going by the page it says it is from:
 * one of the gateway's own, or none (an address the user typed).
 *
 * A page at `local.<zone>` has an origin of its own, which the
 * engine writes as `null`: what its scripts and forms send is refused like
 * another site's, the bundled fonts excepted. What it shows (pictures, styles,
 * scripts, links) is asked for with no Origin, and the engine lets no script of
 * the page read it.
 *
 * A link or a picture may lead from one of the gateway's two hosts to the other,
 * so a GET may say it is from either; what a page's script reads, or a form
 * sends, stays on the page's own host.
 *
 * A POST must say where it is from. Every POST of such a page has the Origin
 * `null`, whatever sends it; a browser too old to send an Origin says it with
 * the Referer.
 */
export function answersLocalRequest(
  host: string,
  request: { method: string; path: string; origin?: string; referer?: string },
): boolean {
  const { method, origin } = request;
  const fromOther = method !== "POST" && isSameLocalOrigin(otherLocalHost(host), request.referer);
  if (!fromOther && !isSameLocalOrigin(host, request.referer)) return false;
  if (method === "POST" && !origin && !request.referer) return false;
  if (origin === "null" && method !== "POST" && YORE_FONT.test(request.path)) return true;
  return isSameLocalOrigin(host, origin);
}

function escapeIndexHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The page a folder with no home page of its own answers with. */
export function renderNoFolderPage(path: string): string {
  const folder = path === "/" ? "/" : path.replace(/\/+$/, "");
  const title = `${folder} has no page`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeIndexHtml(title)}</title>
</head>
<body>
<h1>${escapeIndexHtml(title)}</h1>
<p>This folder has no web page of its own. Open it in Filer to see what it holds.</p>
</body>
</html>
`;
}
