// Assets read from a checkout (or a bundle's resource folder laid out like
// one): its files, `data:` URLs, and remote images through the profile's
// local media cache.
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLocalMedia } from "./local-media.ts";

/** The bytes of a `data:` URL (RFC 2397): base64 or percent-encoded. */
export function decodeDataUrl(url: string): Uint8Array {
  const comma = url.indexOf(",");
  if (comma < 0) throw new Error("Malformed data: URL");
  const header = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  if (/;base64$/i.test(header)) return new Uint8Array(Buffer.from(payload, "base64"));
  return new TextEncoder().encode(decodeURIComponent(payload));
}

export function checkoutAssets(
  repository: string,
  request: (url: string, init?: { signal?: AbortSignal }) => Promise<Response> = fetch,
  profile?: string,
) {
  const root = resolve(repository);
  const localMedia = profile ? nativeLocalMedia(profile) : null;
  return {
    async read(path: string, signal?: AbortSignal) {
      if (signal?.aborted) throw signal.reason;
      // A data: URL carries its own bytes (an inline SVG icon, a generated
      // thumbnail): decode it, as a browser would, instead of refusing it.
      if (path.startsWith("data:")) return decodeDataUrl(path);
      // A remote image (a catalog's thumbnail) is fetched, as the browser's
      // <img> would load it. Only http(s); any other scheme is refused below.
      if (/^https?:\/\//i.test(path)) {
        const local = await localMedia?.read(path, signal);
        if (local) return local;
        const response = await request(path, { signal });
        if (!response.ok)
          throw new Error(`Asset fetch failed (${String(response.status)}): ${path}`);
        return new Uint8Array(await response.arrayBuffer());
      }
      // Bundled app icons use import.meta.url, which is a file: URL in the
      // native Bun host. Resolve it as an absolute file, then apply the same
      // checkout containment check as checkout-relative assets.
      const clean = path.startsWith("/") ? path.slice(1) : path;
      const file = path.startsWith("file:") ? fileURLToPath(path) : resolve(root, clean),
        relation = relative(root, file);
      if (
        relation === ".." ||
        relation.startsWith(".." + sep) ||
        (/^\w+:/.test(path) && !path.startsWith("file:"))
      )
        throw new Error(`Asset is outside checkout: ${path}`);
      return new Uint8Array(await readFile(file, { signal }));
    },
  };
}
