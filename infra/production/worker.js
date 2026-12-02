// Cloudflare serves matching static assets before invoking this handler.
import largeAssets from "./large-assets.json";
import { parseRange } from "./range.js";

async function serveLinuxPackage(request, bucket, key, headers) {
  headers.set(
    "Access-Control-Expose-Headers",
    "Content-Range, Accept-Ranges, ETag, Content-Length",
  );
  const head = request.method === "HEAD";
  const rangeHeader = request.headers.get("Range");
  let object = head || rangeHeader ? await bucket.head(key) : await bucket.get(key);
  if (!object) return new Response(null, { status: 404, headers });

  let range = parseRange(
    rangeHeader,
    request.headers.get("If-Range"),
    object.httpEtag,
    object.size,
  );
  if (range === "unsatisfiable") {
    headers.set("Accept-Ranges", "bytes");
    headers.set("ETag", object.httpEtag);
    headers.set("Content-Range", "bytes */" + object.size);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }

  if (!head && rangeHeader) {
    object = await bucket.get(key, range ? { range, onlyIf: { etagMatches: object.etag } } : {});
    if (!object) return new Response(null, { status: 404, headers });
    // If the object changed after head(), serve the new representation in full.
    if (!("body" in object)) {
      range = null;
      object = await bucket.get(key);
      if (!object) return new Response(null, { status: 404, headers });
    }
  }

  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Type", object.httpMetadata?.contentType ?? "application/octet-stream");
  if (key !== "linux-debian/latest.json") {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }
  headers.set("Content-Length", String(range?.length ?? object.size));
  if (range) {
    const { offset, length } = range;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
  }
  return new Response(head ? null : object.body, { headers, status: range ? 206 : 200 });
}

export default {
  async fetch(request, env) {
    const headers = new Headers({
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    if (request.method !== "GET" && request.method !== "HEAD") {
      headers.set("Allow", "GET, HEAD");
      return new Response(null, { status: 405, headers });
    }
    let path;
    try {
      path = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return new Response(null, { status: 400, headers });
    }
    if (path.startsWith("/packages/linux-debian/")) {
      return serveLinuxPackage(request, env.PACKAGES, path.slice("/packages/".length), headers);
    }
    const file = largeAssets[path];
    if (!file) return new Response(null, { status: 404, headers });

    headers.set("Content-Type", file.type);
    headers.set("Accept-Ranges", "bytes");
    const etag = '"' + file.key.split("/").pop() + '"';
    headers.set("ETag", etag);
    headers.set("Cache-Control", "public, max-age=0, must-revalidate");
    if (request.headers.get("If-None-Match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    headers.set("Content-Length", String(file.size));
    if (request.method === "HEAD") return new Response(null, { headers });
    const range = parseRange(
      request.headers.get("Range"),
      request.headers.get("If-Range"),
      etag,
      file.size,
    );
    if (range === "unsatisfiable") {
      headers.set("Content-Range", "bytes */" + file.size);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      const { offset, length } = range;
      headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
      headers.set("Content-Length", String(range.length));
    }
    const object = await env.FILES.get(file.key, { range: range ?? undefined });
    if (!object) return new Response("Missing release blob", { status: 503 });
    return new Response(object.body, { headers, status: range ? 206 : 200 });
  },
};
