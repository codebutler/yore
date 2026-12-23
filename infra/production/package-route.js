import { parseRange } from "./range.js";

// Retain only metadata for immutable versioned objects in this Worker isolate.
const versionedMetadata = new Map();

function metadataFor(object) {
  return {
    etag: object.etag,
    httpEtag: object.httpEtag,
    size: object.size,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
  };
}

// The remote-image packages: system images a program reads in place with
// range requests (linux-debian, champagne-root), each under its own prefix
// with versioned, immutable objects and a mutable latest.json.
export const RANGE_PACKAGES = ["linux-debian", "champagne-root"];

// The pacman repository of the Linux desktop (packages/arch/<architecture>/):
// a package's file never changes, its database does with every release.
const PACMAN = "arch";

export function isRangePackagePath(path) {
  return [...RANGE_PACKAGES, PACMAN].some((id) => path.startsWith("/packages/" + id + "/"));
}

/** Where `path` is kept. What pacman installs has a bucket of its own, with keys
 *  no other workflow has (docs/linux-desktop.md, "The repository"). */
export function packageBucket(env, path) {
  return path.startsWith("/packages/" + PACMAN + "/") ? env.PACMAN : env.PACKAGES;
}

function isVersioned(key) {
  return key.startsWith(PACMAN + "/")
    ? /\.pkg\.tar(\.[a-z0-9]+)?$/.test(key.replace(/\.sig$/, ""))
    : RANGE_PACKAGES.some((id) => new RegExp("^" + id + "/[^/]+/.+$").test(key));
}

export async function serveLinuxPackage(request, bucket, key, headers) {
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Allow-Methods", "GET, HEAD");
    headers.set("Access-Control-Allow-Headers", "Range, If-Range, If-None-Match");
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }

  // Packages are read by programs. Opened as a page, one runs no scripts and
  // has an origin of its own.
  headers.set("Content-Security-Policy", "sandbox");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set(
    "Access-Control-Expose-Headers",
    "Content-Range, Accept-Ranges, ETag, Content-Length",
  );
  const head = request.method === "HEAD";
  const rangeHeader = request.headers.get("Range");
  const versioned = isVersioned(key);
  let metadata;
  let range = null;
  if (head || rangeHeader) {
    metadata = head ? undefined : versionedMetadata.get(key);
    if (!metadata) {
      const object = await bucket.head(key);
      if (!object) {
        versionedMetadata.delete(key);
        return new Response(null, { status: 404, headers });
      }
      metadata = metadataFor(object);
      if (versioned) versionedMetadata.set(key, metadata);
    }
    range = parseRange(
      rangeHeader,
      request.headers.get("If-Range"),
      metadata.httpEtag,
      metadata.size,
    );
    if (range === "unsatisfiable") {
      headers.set("Accept-Ranges", "bytes");
      headers.set("ETag", metadata.httpEtag);
      headers.set("Content-Range", "bytes */" + metadata.size);
      headers.set("Content-Length", "0");
      return new Response(null, { status: 416, headers });
    }
  }

  let body = null;
  if (!head) {
    let object = range
      ? await bucket.get(key, { range, onlyIf: { etagMatches: metadata.etag } })
      : await bucket.get(key);
    if (object && !("body" in object)) {
      // If a guarded read fails, evict the old metadata and serve the current object in full.
      versionedMetadata.delete(key);
      range = null;
      object = await bucket.get(key);
    }
    if (!object) {
      versionedMetadata.delete(key);
      return new Response(null, { status: 404, headers });
    }
    if (!range) metadata = metadataFor(object);
    body = object.body;
  }

  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", metadata.httpEtag);
  headers.set("Content-Type", metadata.contentType);
  if (versioned) headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("Content-Length", String(range?.length ?? metadata.size));
  if (range) {
    const { offset, length } = range;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${metadata.size}`);
  }
  return new Response(body, { headers, status: range ? 206 : 200 });
}
