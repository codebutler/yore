/** A readable URL owned by one filesystem cache entry. The filesystem decides
 * when it expires; the concrete host releases the resource behind it. */
export interface FileContentUrl {
  readonly url: string;
  readonly release: () => void;
}

/** Host operations needed by static and URL-backed file reads. Backend-owned
 * bytes and inline data URLs do not need this capability. */
export interface FileContentHost {
  readSiteFile(path: string): Promise<Blob>;
  /** `siteFileUrl` with this host's base. */
  siteFileUrl(path: string): URL;
  createReadUrl(blob: Blob): FileContentUrl;
}

/** The address of a file of the site itself, whose files are all under
 *  `base`. `path` is relative to it and may not lead out of it, whatever that
 *  base is; anything else throws. */
export function siteFileUrl(path: string, base: URL): URL {
  const url = URL.canParse(path, base.href) ? new URL(path, base.href) : null;
  // A URL drops some control characters, and a disk reads an encoded separator
  // as one. A scheme makes a path relative or not by what the base's is.
  const plain = !/\p{Cc}|%(2f|5c|00)|^[a-z][a-z\d+.-]*:/iu.test(path);
  if (!url || !plain || !url.href.startsWith(base.href))
    throw new Error("not a file of this site: " + path);
  return url;
}
