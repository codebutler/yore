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
