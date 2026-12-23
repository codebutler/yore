/** A readable URL owned by one filesystem cache entry. The filesystem decides
 * when it expires; the concrete host releases the resource behind it. */
export interface FileContentUrl {
  readonly url: string;
  release(): void;
}

/** Host operations needed by static and URL-backed file reads. Backend-owned
 * bytes and inline data URLs do not need this capability. */
export interface FileContentHost {
  readSiteFile(path: string): Promise<Blob>;
  createReadUrl(blob: Blob): FileContentUrl;
}

/** Whether `path` names a file of the site itself: relative to its base, and
 *  inside it. Nothing with an address of its own does. */
export function isSiteFile(path: string): boolean {
  const base = "https://site.invalid/base/";
  // An encoded separator is a character to a URL and a separator to a disk.
  if (/%(2f|5c|00)/i.test(path) || !URL.canParse(path, base)) return false;
  return new URL(path, base).href.startsWith(base);
}
