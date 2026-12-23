import { expect, test } from "bun:test";
import { isRangePackagePath, packageBucket, serveLinuxPackage } from "./package-route.js";

function fakeBucket(bytes = "0123456789") {
  const calls = [];
  const bucket = {
    calls,
    bytes,
    etag: "first",
    async head(key) {
      calls.push(["head", key]);
      return this.bytes === null ? null : this.metadata();
    },
    async get(key, options) {
      calls.push(["get", key, options]);
      if (this.bytes === null) return null;
      const metadata = this.metadata();
      if (options?.onlyIf && options.onlyIf.etagMatches !== this.etag) return metadata;
      const { offset = 0, length = this.bytes.length } = options?.range ?? {};
      return { ...metadata, body: this.bytes.slice(offset, offset + length) };
    },
    metadata() {
      return {
        etag: this.etag,
        httpEtag: `"${this.etag}"`,
        size: this.bytes.length,
        httpMetadata: { contentType: "application/octet-stream", contentEncoding: "gzip" },
      };
    },
  };
  return bucket;
}

function request(bucket, key, method, headers) {
  return serveLinuxPackage(
    new Request(`https://yore.computer/packages/${key}`, { method, headers }),
    bucket,
    key,
    new Headers({
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "cross-origin",
    }),
  );
}

test("answers preflight without touching R2", async () => {
  const bucket = fakeBucket();
  const response = await request(bucket, "linux-debian/preflight/debian.erofs", "OPTIONS", {
    Origin: "http://localhost:8000",
    "Access-Control-Request-Method": "GET",
    "Access-Control-Request-Headers": "range,if-range,if-none-match",
  });
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD");
  expect(response.headers.get("Access-Control-Allow-Headers")).toBe(
    "Range, If-Range, If-None-Match",
  );
  expect(response.headers.get("Access-Control-Max-Age")).toBe("86400");
  expect(response.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
  expect(response.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
  expect(bucket.calls).toEqual([]);
});

test("returns 206 with a single guarded R2 call on a warm versioned key", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/cached/debian.erofs";
  const headers = { Range: "bytes=-3", "If-Range": '"first"' };
  for (let i = 0; i < 2; i++) {
    const response = await request(bucket, key, "GET", headers);
    expect(response.status).toBe(206);
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Content-Range")).toBe("bytes 7-9/10");
    expect(response.headers.get("Content-Length")).toBe("3");
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(response.headers.get("Content-Encoding")).toBeNull();
    expect(response.headers.get("ETag")).toBe('"first"');
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toBe("789");
  }
  const options = { range: { offset: 7, length: 3 }, onlyIf: { etagMatches: "first" } };
  expect(bucket.calls).toEqual([
    ["head", key],
    ["get", key, options],
    ["get", key, options],
  ]);
});

test("returns 416 without reading the body", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/unsatisfiable/debian.erofs";
  const response = await request(bucket, key, "GET", { Range: "bytes=10-" });
  expect(response.status).toBe(416);
  expect(response.headers.get("Content-Range")).toBe("bytes */10");
  expect(response.headers.get("Content-Length")).toBe("0");
  expect(response.body).toBeNull();
  expect(bucket.calls).toEqual([["head", key]]);
});

test("serves full and ranged HEAD from metadata", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/head/debian.erofs";
  const full = await request(bucket, key, "HEAD");
  expect(full.status).toBe(200);
  expect(full.headers.get("Content-Length")).toBe("10");
  expect(full.body).toBeNull();
  const partial = await request(bucket, key, "HEAD", { Range: "bytes=2-3" });
  expect(partial.status).toBe(206);
  expect(partial.headers.get("Content-Range")).toBe("bytes 2-3/10");
  expect(partial.headers.get("Content-Length")).toBe("2");
  expect(partial.body).toBeNull();
  expect(bucket.calls.every(([method]) => method === "head")).toBe(true);
});

test("returns a CORS-readable 404 and evicts a deleted object", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/missing/debian.erofs";
  const headers = { Range: "bytes=0-1" };
  expect((await request(bucket, key, "GET", headers)).status).toBe(206);
  bucket.bytes = null;
  const response = await request(bucket, key, "GET", headers);
  expect(response.status).toBe(404);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Expose-Headers")).toBe(
    "Content-Range, Accept-Ranges, ETag, Content-Length",
  );
  expect((await request(bucket, key, "GET", headers)).status).toBe(404);
  expect(bucket.calls.at(-1)).toEqual(["head", key]);
});

test("evicts a failed If-Match entry and falls back to the current full object", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/replaced/debian.erofs";
  const headers = { Range: "bytes=1-3", "If-Range": '"first"' };
  expect((await request(bucket, key, "GET", headers)).status).toBe(206);
  bucket.bytes = "replacement";
  bucket.etag = "second";
  bucket.calls.length = 0;
  const response = await request(bucket, key, "GET", headers);
  expect(response.status).toBe(200);
  expect(response.headers.get("ETag")).toBe('"second"');
  expect(response.headers.get("Content-Range")).toBeNull();
  expect(await response.text()).toBe("replacement");
  expect(bucket.calls).toEqual([
    ["get", key, { range: { offset: 1, length: 3 }, onlyIf: { etagMatches: "first" } }],
    ["get", key, undefined],
  ]);
  bucket.calls.length = 0;
  const next = await request(bucket, key, "GET", { Range: "bytes=1-3" });
  expect(next.headers.get("Content-Range")).toBe("bytes 1-3/11");
  expect(await next.text()).toBe("epl");
  expect(bucket.calls[0]).toEqual(["head", key]);
});

test("always fetches fresh metadata for latest.json", async () => {
  const bucket = fakeBucket();
  const key = "linux-debian/latest.json";
  const headers = { Range: "bytes=0-1" };
  expect((await request(bucket, key, "GET", headers)).status).toBe(206);
  bucket.bytes = "fresh";
  bucket.etag = "second";
  bucket.calls.length = 0;
  const response = await request(bucket, key, "GET", headers);
  expect(response.status).toBe(206);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Range")).toBe("bytes 0-1/5");
  expect(await response.text()).toBe("fr");
  expect(bucket.calls[0]).toEqual(["head", key]);
});

test("routes every remote-image package and nothing else", () => {
  expect(isRangePackagePath("/packages/linux-debian/1/debian.erofs")).toBe(true);
  expect(isRangePackagePath("/packages/champagne-root/latest.json")).toBe(true);
  expect(isRangePackagePath("/packages/arch/aarch64/yore.db")).toBe(true);
  expect(isRangePackagePath("/packages/omnia/3.iso")).toBe(false);
  expect(isRangePackagePath("/packages/champagne-rooted/x")).toBe(false);
});

test("pacman's packages come from a bucket of their own, or from none", () => {
  const env = { PACKAGES: "packages", PACMAN: "pacman" };
  expect(packageBucket(env, "/packages/arch/aarch64/yore.db")).toBe("pacman");
  expect(packageBucket(env, "/packages/champagne-root/latest.json")).toBe("packages");
  expect(packageBucket({ PACKAGES: "packages" }, "/packages/arch/aarch64/yore.db")).toBeUndefined();
});

test("serves a champagne-root piece range as immutable", async () => {
  const bucket = fakeBucket();
  const key = "champagne-root/1/root.pieces";
  const response = await request(bucket, key, "GET", { Range: "bytes=2-4" });
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 2-4/10");
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
  expect(await response.text()).toBe("234");
});

test("a pacman package is kept by caches, the repository's database by none", async () => {
  const cached = async (key) =>
    (await request(fakeBucket(), key, "GET", {})).headers.get("Cache-Control");
  const forever = "public, max-age=31536000, immutable";
  const name = "arch/aarch64/yore-desktop-0.1.0.r1.gabc-1-aarch64.pkg.tar.zst";
  expect(await cached(name)).toBe(forever);
  expect(await cached(`${name}.sig`)).toBe(forever);
  for (const database of ["yore.db", "yore.db.sig", "yore.files", "yore.db.tar.gz"])
    expect(await cached(`arch/aarch64/${database}`)).toBe("no-store");
  const { headers, status } = await request(fakeBucket(), name, "GET", { Range: "bytes=4-" });
  expect(status).toBe(206);
  expect(headers.get("Content-Range")).toBe("bytes 4-9/10");
});

test("no answer for a package is a page of the site", async () => {
  const bucket = fakeBucket();
  for (const [method, headers] of [
    ["GET", {}],
    ["GET", { Range: "bytes=0-1" }],
    ["GET", { Range: "bytes=99-" }],
    ["HEAD", {}],
  ]) {
    const response = await request(bucket, "champagne-root/2/seed.json", method, headers);
    expect(response.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  }
});
