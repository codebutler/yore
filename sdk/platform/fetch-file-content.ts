import { siteFileUrl, type FileContentHost } from "./file-content.ts";

/** Browser and Bun realization. The immutable site base also works for a
 * checkout's file: URLs in Bun; it never depends on a document URL. */
export function createFetchFileContentHost(siteBase: URL): FileContentHost {
  const base = new URL(siteBase); // the caller may change its own
  return {
    async readSiteFile(path) {
      const response = await fetch(siteFileUrl(path, base));
      if (!response.ok) throw new Error("fetch " + path + " → HTTP " + String(response.status));
      return response.blob();
    },
    siteFileUrl: (path) => siteFileUrl(path, base),
    createReadUrl(blob) {
      const url = URL.createObjectURL(blob);
      let active = true;
      return {
        url,
        release() {
          if (!active) return;
          active = false;
          URL.revokeObjectURL(url);
        },
      };
    },
  };
}
