// `fetch` for an address a program gives.
//
// In a browser an address leads to the web or to something the page made
// itself. Bun's `fetch` also reads the computer's own files (`file:`) and the
// storage account in the environment (`s3:`), so in a packaged app an address
// would lead past the file system and its rules. An address of any other kind
// than the ones below is refused, as a browser refuses it. Yore's own assets,
// which Bun does read as `file:`, go through plain `fetch`.
const WEB = new Set(["http:", "https:", "blob:", "data:"]);

/** Whether `url` leads to the web, or to a blob or data address. A relative
 *  one does: it is of the site the page came from. */
export function isFetchable(url: string): boolean {
  try {
    return WEB.has(new URL(url, "https://site.invalid/").protocol);
  } catch {
    // No address at all: `fetch` says so in its own words.
    return true;
  }
}

/** `fetch`, refusing an address that does not lead to the web. (A redirect
 *  away from the web is refused by `fetch` itself.) */
export function webFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!isFetchable(url))
    return Promise.reject(new TypeError(`Not an address on the web: ${url.trim()}`));
  return globalThis.fetch(url, init);
}
