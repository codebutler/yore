// local-gateway-host.ts — pure Host/path helpers for the file:// gateway.
// Leaf module (bun-safe): no VFS, no Wren, no DOM.

import { stripHostPort } from "./directory-page.ts";

export const LOCAL_FILE_LABEL = "local";

/** Return the matched DNS zone when Host is `local.<zone>`, else null. */
export function matchLocalFileHost(
  hostHeader: string | undefined,
  zones: readonly string[],
): string | null {
  if (!hostHeader) return null;
  const host = stripHostPort(hostHeader).toLowerCase();
  for (const zone of zones) {
    const z = String(zone || "")
      .trim()
      .toLowerCase()
      .replace(/\.$/, "");
    if (!z) continue;
    if (host === `${LOCAL_FILE_LABEL}.${z}`) return z;
  }
  return null;
}

/**
 * Normalize the HTTP path to an absolute VFS path — collapses `//` and
 * resolves `..` segments (popping the preceding segment, clamped at root).
 * This does NOT scope the result to any subtree: the gateway intentionally
 * serves the whole VFS namespace by design (mirroring real file:// browsing),
 * and every path this can produce is already directly reachable by its own
 * plain request path with no `..` involved — resolving `..` grants no wider
 * access than the gateway already exposes. Access control (who may reach
 * this host at all) is `isSameLocalOrigin` below, not path shape.
 */
export function vfsPathFromRequestPath(path: string): string {
  let p = String(path || "/");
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

/** One row of a folder index. */
export interface FolderIndexEntry {
  readonly name: string;
  readonly folder: boolean;
}

function escapeIndexHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

/**
 * The page a folder with no home page of its own serves: an index of what
 * it holds, folders first, each a link — what a browser shows for a
 * `file:///` folder. Without it the folder was served as bytes, which Surf
 * offered to save.
 */
export function renderFolderIndex(path: string, entries: readonly FolderIndexEntry[]): string {
  const folder = path === "/" ? "/" : path.replace(/\/+$/, "");
  const base = folder === "/" ? "" : folder;
  const sorted = [...entries].sort(
    (a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name),
  );
  const rows: string[] = [];
  if (folder !== "/") {
    const parent = folder.slice(0, folder.lastIndexOf("/")) || "/";
    rows.push(`<li><a href="${escapeIndexHtml(encodePath(parent))}/">../</a></li>`);
  }
  for (const entry of sorted) {
    const href = encodePath(`${base}/${entry.name}`) + (entry.folder ? "/" : "");
    const label = entry.name + (entry.folder ? "/" : "");
    rows.push(`<li><a href="${escapeIndexHtml(href)}">${escapeIndexHtml(label)}</a></li>`);
  }
  const title = `Index of ${folder}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeIndexHtml(title)}</title>
</head>
<body>
<h1>${escapeIndexHtml(title)}</h1>
<ul>
${rows.join("\n")}
</ul>
</body>
</html>
`;
}
