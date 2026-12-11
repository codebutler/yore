import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Parse a single HTTP byte-range header against a file of `size` bytes.
 * @param {string | undefined} header
 * @param {number} size
 * @returns {{ start: number, end: number } | "unsatisfiable" | null}
 */
export function parseByteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || "");
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
    return "unsatisfiable";
  }
  return { start, end };
}

/**
 * Download `latest.json` and the `debian.erofs` image it points to from
 * `upstreamOrigin`, verify size + SHA-256, and serve them on a local loopback
 * HTTP server with full Range (206), CORS, and CORP support.
 *
 * @param {string} upstreamOrigin
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export async function startDebianImageMirror(upstreamOrigin, { fetchImpl = fetch } = {}) {
  const upstream = new URL(upstreamOrigin).origin;
  const pointerUrl = new URL("/packages/linux-debian/latest.json", upstream).href;
  const pointerRes = await fetchImpl(pointerUrl, { cache: "no-store" });
  if (!pointerRes.ok) {
    throw new Error(`GET ${pointerUrl} returned HTTP ${String(pointerRes.status)}`);
  }
  const pointerText = await pointerRes.text();
  /** @type {unknown} */
  const rawPointer = JSON.parse(pointerText);
  const pointer =
    rawPointer && typeof rawPointer === "object"
      ? /** @type {{ version?: unknown, abi?: unknown, image?: unknown }} */ (rawPointer)
      : null;
  const imageMeta =
    pointer?.image && typeof pointer.image === "object"
      ? /** @type {{ url?: unknown, bytes?: unknown, sha256?: unknown }} */ (pointer.image)
      : null;
  if (
    !pointer ||
    !imageMeta ||
    typeof pointer.version !== "string" ||
    !pointer.version ||
    typeof pointer.abi !== "number" ||
    typeof imageMeta.url !== "string" ||
    typeof imageMeta.bytes !== "number" ||
    typeof imageMeta.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(imageMeta.sha256)
  ) {
    throw new Error(`Invalid Debian image pointer from ${pointerUrl}`);
  }

  const imageUrl = new URL(imageMeta.url, upstream);
  const imagePath = imageUrl.pathname;
  const scratch = await mkdtemp(join(tmpdir(), "linux-debian-mirror-"));
  const imageFile = join(scratch, "debian.erofs");

  try {
    const imageRes = await fetchImpl(imageUrl.href);
    if (!imageRes.ok || !imageRes.body) {
      throw new Error(`GET ${imageUrl.href} returned HTTP ${String(imageRes.status)}`);
    }
    const hash = createHash("sha256");
    const reader = Readable.from(imageRes.body);
    reader.on("data", (/** @type {Uint8Array} */ chunk) => {
      hash.update(chunk);
    });
    await pipeline(reader, createWriteStream(imageFile));

    const { size } = await stat(imageFile);
    if (size !== imageMeta.bytes) {
      throw new Error(
        `Mirrored Debian image is ${String(size)} bytes, expected ${String(imageMeta.bytes)}`,
      );
    }
    const sha256 = hash.digest("hex");
    if (sha256 !== imageMeta.sha256) {
      throw new Error(`Mirrored Debian image SHA-256 is ${sha256}, expected ${imageMeta.sha256}`);
    }

    const pointerBuf = Buffer.from(pointerText, "utf8");
    const etag = `"${sha256.slice(0, 32)}"`;

    const server = createServer((req, res) => {
      const baseHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, ETag, Content-Length",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "cross-origin",
      };
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");

      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          ...baseHeaders,
          "Access-Control-Allow-Methods": "GET, HEAD",
          "Access-Control-Allow-Headers": "Range, If-Range, If-None-Match",
          "Access-Control-Max-Age": "86400",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...baseHeaders, Allow: "GET, HEAD, OPTIONS" });
        res.end();
        return;
      }

      if (reqUrl.pathname === "/packages/linux-debian/latest.json") {
        res.writeHead(200, {
          ...baseHeaders,
          "Content-Type": "application/json",
          "Content-Length": String(pointerBuf.byteLength),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        });
        res.end(req.method === "HEAD" ? undefined : pointerBuf);
        return;
      }

      if (reqUrl.pathname === imagePath) {
        const range = parseByteRange(req.headers.range, size);
        if (range === "unsatisfiable") {
          res.writeHead(416, {
            ...baseHeaders,
            "Accept-Ranges": "bytes",
            ETag: etag,
            "Content-Range": `bytes */${String(size)}`,
            "Content-Length": "0",
          });
          res.end();
          return;
        }
        const headers = {
          ...baseHeaders,
          "Content-Type": "application/octet-stream",
          "Accept-Ranges": "bytes",
          ETag: etag,
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Length": String(range ? range.end - range.start + 1 : size),
          ...(range
            ? {
                "Content-Range": `bytes ${String(range.start)}-${String(range.end)}/${String(size)}`,
              }
            : {}),
        };
        res.writeHead(range ? 206 : 200, headers);
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        const stream = range
          ? createReadStream(imageFile, { start: range.start, end: range.end })
          : createReadStream(imageFile);
        stream.on("error", () => res.destroy());
        stream.pipe(res);
        return;
      }

      res.writeHead(404, { ...baseHeaders, "Cache-Control": "no-store" });
      res.end();
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve(undefined);
      });
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Failed to bind local Debian image mirror");
    }

    return {
      origin: `http://127.0.0.1:${String(address.port)}`,
      version: pointer.version,
      bytes: size,
      async close() {
        await new Promise((resolve) => {
          server.close(() => {
            resolve(undefined);
          });
        });
        await rm(scratch, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}
