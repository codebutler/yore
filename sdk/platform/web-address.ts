// Which addresses are on the web: the one rule for what a designer and a
// document that waits for the user do not load, and for what a program is asked
// about before it reaches it (sdk/net/http.ts).

// A relative address is read against this. Its scheme is one a page is never
// on, since "http:name" is relative to a page on http and absolute elsewhere.
const HERE = "wss://here.invalid/";

/** Where Yore itself comes from, whose files are no news to anybody; "" where
 *  that is no web server. This module is one of them. */
export const SITE: string = ownSite();

function ownSite(): string {
  try {
    return /^https?:\/\/[^/]+/.exec(import.meta.url)?.[0] ?? "";
  } catch {
    // A packaged app's modules load before they know its folder, in which
    // `import.meta.url` is then looked for; that is no web server.
    return "";
  }
}

/** Where Yore's own files are; "" where that is no web server. */
export const FILES: readonly string[] = SITE
  ? ["sdk/", "fonts/", "img/", "vendor/", "blog/assets/"].map(
      (folder) => new URL(`../../${folder}`, import.meta.url).href,
    )
  : [];

/** Whether showing what is at `address` asks a computer for it that Yore does
 *  not come from. */
export function isWebAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address, HERE);
  } catch {
    return false; // nothing can be loaded from it
  }
  // Yore's own, but for the path that brings what is elsewhere (sw.js).
  if (url.host === "here.invalid" || (SITE && url.origin === SITE))
    return url.pathname.endsWith("media-proxy");
  if (url.protocol === "wss:") return true;
  return !["data:", "blob:", "file:"].includes(url.protocol);
}
