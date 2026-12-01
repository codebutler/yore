// Cloudflare serves matching static assets before invoking this handler.
import largeAssets from "./large-assets.json";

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
    let range;
    const ifRange = request.headers.get("If-Range");
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
    if (match && (match[1] || match[2]) && (!ifRange || ifRange === etag)) {
      const start = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]), file.size - 1) : file.size - 1;
      if (start > end) {
        headers.set("Content-Range", "bytes */" + file.size);
        headers.set("Content-Length", "0");
        return new Response(null, { status: 416, headers });
      }
      range = { offset: start, length: end - start + 1 };
      headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
      headers.set("Content-Length", String(range.length));
    }
    const object = await env.FILES.get(file.key, { range });
    if (!object) return new Response("Missing release blob", { status: 503 });
    return new Response(object.body, { headers, status: range ? 206 : 200 });
  },
};
