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

/** Normalize the HTTP path to an absolute VFS path. */
export function vfsPathFromRequestPath(path: string): string {
  let p = String(path || "/");
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep raw */
  }
  if (!p.startsWith("/")) p = "/" + p;
  // Collapse // and reject .. traversal.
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
