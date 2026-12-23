// What a request's headers say of where it comes from in a page.

/**
 * Whether the engine asks for a page to put in the tab, rather than for a
 * picture, a style, a script, a frame or something a script fetches. Engines say
 * so with Sec-Fetch-*, but only to secure addresses, and Yore's are plain http.
 * There, `Upgrade-Insecure-Requests` marks a page or a frame, no page can put it
 * on anything else, and Gecko's priority tells the two apart. An old browser
 * marks nothing, and counts as no navigation. Whether the user pressed a link or
 * a script went there, no header says.
 */
export function isPageNavigation(headers: Readonly<Record<string, string>>): boolean {
  const destination = headers["sec-fetch-dest"];
  const mode = headers["sec-fetch-mode"];
  if (destination !== undefined || mode !== undefined)
    return destination === "document" && mode === "navigate";
  if (headers["upgrade-insecure-requests"] !== "1") return false;
  const urgency = /(?:^|[,\s])u=(\d)/.exec(headers["priority"] ?? "")?.[1];
  return urgency === undefined || urgency === "0";
}
