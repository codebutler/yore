// Which addresses are on the web: the one rule for what a designer and a
// document that waits for the user do not load.

// A relative address is read against this. Its scheme is one a page is never
// on, since "http:name" is relative to a page on http and absolute elsewhere.
const HERE = "wss://here.invalid/";

/** Where Yore itself comes from, whose files are no news to anybody; "" where
 *  that is no web server. This module is one of them. */
export const SITE: string = /^https?:\/\/[^/]+/.exec(import.meta.url)?.[0] ?? "";

/** Whether showing what is at `address` asks a computer for it that Yore does
 *  not come from. */
export function isWebAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address, HERE);
  } catch {
    return false; // nothing can be loaded from it
  }
  if (SITE && url.origin === SITE) return false;
  if (url.protocol === "wss:") return url.host !== "here.invalid";
  return !["data:", "blob:", "file:"].includes(url.protocol);
}
