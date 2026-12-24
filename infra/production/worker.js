// Cloudflare serves matching static assets before invoking this handler.
import largeAssets from "./large-assets.json";
import { isRangePackagePath, packageBucket, serveLinuxPackage } from "./package-route.js";
import { parseRange } from "./range.js";

export default {
  async fetch(request, env) {
    const headers = new Headers({
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    const read = request.method === "GET" || request.method === "HEAD";
    let path;
    try {
      path = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      if (read) return new Response(null, { status: 400, headers });
    }
    if (path && isRangePackagePath(path) && (read || request.method === "OPTIONS")) {
      const bucket = packageBucket(env, path);
      // Its owner has not made it yet.
      if (!bucket) return new Response(null, { status: 404, headers });
      return serveLinuxPackage(request, bucket, path.slice("/packages/".length), headers);
    }
    if (!read) {
      headers.set("Allow", "GET, HEAD");
      return new Response(null, { status: 405, headers });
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
