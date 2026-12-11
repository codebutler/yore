import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { parseByteRange, startDebianImageMirror } from "./debian-image-mirror.mjs";

interface PointerPayload {
  version: string;
  abi: number;
  image: {
    url: string;
    bytes: number;
    sha256: string;
  };
  packages: string;
}

function makeFakeFetch(payload: string, { overrideSha256 }: { overrideSha256?: string } = {}) {
  const bytes = Buffer.from(payload, "utf8");
  const sha256 = overrideSha256 ?? createHash("sha256").update(bytes).digest("hex");
  const version = sha256.slice(0, 16);
  const pointer: PointerPayload = {
    version,
    abi: 4,
    image: {
      url: `/packages/linux-debian/${version}/debian.erofs`,
      bytes: bytes.byteLength,
      sha256,
    },
    packages: `/packages/linux-debian/${version}/packages.txt`,
  };

  return ((input: RequestInfo | URL): Promise<Response> => {
    const pathname = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    ).pathname;
    if (pathname === "/packages/linux-debian/latest.json") {
      return Promise.resolve(
        new Response(JSON.stringify(pointer), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (pathname === pointer.image.url) {
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  }) as typeof fetch;
}

describe("parseByteRange", () => {
  test("parses explicit, open-ended, and suffix ranges", () => {
    expect(parseByteRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
    expect(parseByteRange("bytes=6-", 10)).toEqual({ start: 6, end: 9 });
    expect(parseByteRange("bytes=-4", 10)).toEqual({ start: 6, end: 9 });
    expect(parseByteRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 });
  });

  test("rejects unsatisfiable and malformed ranges", () => {
    expect(parseByteRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=5-2", 10)).toBe("unsatisfiable");
    expect(parseByteRange("items=0-3", 10)).toBeNull();
    expect(parseByteRange(undefined, 10)).toBeNull();
  });
});

describe("startDebianImageMirror", () => {
  test("serves latest.json, 206 byte ranges, preflight OPTIONS, and 416/404", async () => {
    const mirror = await startDebianImageMirror("https://example.test", {
      fetchImpl: makeFakeFetch("0123456789abcdef"),
    });
    try {
      const latest = await fetch(`${mirror.origin}/packages/linux-debian/latest.json`);
      expect(latest.status).toBe(200);
      expect(latest.headers.get("content-type")).toBe("application/json");
      expect(latest.headers.get("access-control-allow-origin")).toBe("*");
      expect(latest.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      const pointer = (await latest.json()) as PointerPayload;
      expect(pointer.version).toBe(mirror.version);

      const preflight = await fetch(`${mirror.origin}${pointer.image.url}`, {
        method: "OPTIONS",
        headers: {
          Origin: "http://127.0.0.1:8978",
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "range",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-headers")).toContain("Range");

      const partial = await fetch(`${mirror.origin}${pointer.image.url}`, {
        headers: { Range: "bytes=4-9" },
      });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe("bytes 4-9/16");
      expect(partial.headers.get("content-length")).toBe("6");
      expect(partial.headers.get("accept-ranges")).toBe("bytes");
      expect(await partial.text()).toBe("456789");

      const unsatisfiable = await fetch(`${mirror.origin}${pointer.image.url}`, {
        headers: { Range: "bytes=16-" },
      });
      expect(unsatisfiable.status).toBe(416);
      expect(unsatisfiable.headers.get("content-range")).toBe("bytes */16");

      const missing = await fetch(`${mirror.origin}/packages/linux-debian/missing`);
      expect(missing.status).toBe(404);
    } finally {
      await mirror.close();
    }
  });

  test("rejects an upstream image whose SHA-256 does not match latest.json", async () => {
    let caught: unknown = null;
    try {
      await startDebianImageMirror("https://example.test", {
        fetchImpl: makeFakeFetch("0123456789abcdef", {
          overrideSha256: "0".repeat(64),
        }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught instanceof Error ? caught.message : "").toContain("SHA-256");
  });
});
