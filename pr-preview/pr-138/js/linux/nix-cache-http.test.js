// @ts-nocheck
// Tests for the HTTP binary-cache client (Phase E/N2-proper). Headless (bun):
// a mock fetch, no real network. The producer↔HTTP↔substituter round-trip with
// real xz lives in the e2e (scripts/linux-demo/substitute-http.mjs) so `bun
// test` doesn't depend on the system `xz`.
import { test, expect, describe } from "bun:test";
import { httpBinaryCache } from "./nix-cache-http.js";

// A mock fetch backed by an in-memory { path: body } map.
function mockFetch(files) {
  return async (url) => {
    const path = url.replace("https://cache.example/", "");
    if (!(path in files)) return new Response(null, { status: 404 });
    return new Response(files[path]);
  };
}

describe("nix-cache-http", () => {
  test("narInfo fetches <hash>.narinfo and returns its text", async () => {
    const cache = httpBinaryCache("https://cache.example/", {
      fetch: mockFetch({ "abc123.narinfo": "StorePath: /nix/store/abc123-foo\n" }),
    });
    expect(await cache.narInfo("abc123")).toBe("StorePath: /nix/store/abc123-foo\n");
  });

  test("a missing path (404) resolves to null, not an error", async () => {
    const cache = httpBinaryCache("https://cache.example/", { fetch: mockFetch({}) });
    expect(await cache.narInfo("missing")).toBeNull();
  });

  test("fetchNar returns the NAR bytes at the narinfo's URL", async () => {
    const bytes = new Uint8Array([0xfd, 0x37, 0x7a, 0x58, 0x5a]); // xz magic-ish
    const cache = httpBinaryCache("https://cache.example/", {
      fetch: mockFetch({ "nar/deadbeef.nar.xz": bytes }),
    });
    expect(await cache.fetchNar("nar/deadbeef.nar.xz")).toEqual(bytes);
  });

  test("a server error (non-404) throws", async () => {
    const failing = async () => new Response(null, { status: 500 });
    const cache = httpBinaryCache("https://cache.example/", { fetch: failing });
    await expect(cache.narInfo("x")).rejects.toThrow(/HTTP 500/);
    await expect(cache.fetchNar("nar/x")).rejects.toThrow(/HTTP 500/);
  });

  test("a base URL without a trailing slash still builds correct paths", async () => {
    let seen = "";
    const cache = httpBinaryCache("https://cache.example", {
      fetch: async (url) => {
        seen = url;
        return new Response("ok");
      },
    });
    await cache.narInfo("h");
    expect(seen).toBe("https://cache.example/h.narinfo");
  });
});
