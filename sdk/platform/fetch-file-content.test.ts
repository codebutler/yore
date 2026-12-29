import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createFetchFileContentHost } from "./fetch-file-content.ts";
import { siteFileUrl } from "./file-content.ts";

test("site reads preserve relative URL resolution, response bytes, MIME and HTTP failures", async () => {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      paths.push(path);
      return path.endsWith("missing")
        ? new Response("missing", { status: 404 })
        : new Response(new Uint8Array([0, 255, 128, 65]), {
            headers: { "Content-Type": "application/x-file-fixture" },
          });
    },
  });
  try {
    const base = new URL("preview/", server.url);
    const host = createFetchFileContentHost(base);
    base.pathname = "/changed/";
    const blob = await host.readSiteFile("assets/name%20with%20spaces.bin");
    expect(paths).toEqual(["/preview/assets/name%20with%20spaces.bin"]);
    expect(blob.type).toBe("application/x-file-fixture");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0, 255, 128, 65]));
    await rejects(host.readSiteFile("assets/missing"), /fetch assets\/missing → HTTP 404/);
    const lease = host.createReadUrl(blob);
    try {
      const response = await fetch(lease.url);
      expect(response.headers.get("content-type")).toBe(blob.type);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(
        new Uint8Array([0, 255, 128, 65]),
      );
    } finally {
      lease.release();
    }
    lease.release();
    await rejects(fetch(lease.url));
  } finally {
    await server.stop(true);
  }
});

test("a file of the site is under its real base, whatever that is", () => {
  for (const base of ["http://host/app/", "https://host/", "file:///srv/yore/"]) {
    const url = (path: string) => siteFileUrl(path, new URL(base)).href;
    expect(url("music/a%20b.mid")).toBe(`${base}music/a%20b.mid`);
    expect(url("a/../b")).toBe(`${base}b`);
    for (const path of [
      "http:x/y",
      "https:x/y",
      "file:x/y",
      "file:///srv/yore/../x",
      "//other/x",
      "\\\\other/x",
      "a\r\nb",
      "a%2f..%2f..%2fx",
      "a%5C..%5Cx",
    ])
      expect(() => url(path)).toThrow("not a file of this site");
  }
  for (const base of ["http://host/app/", "file:///srv/yore/"])
    for (const path of ["../x", "/x", "%2e%2e/x"])
      expect(() => siteFileUrl(path, new URL(base))).toThrow("not a file of this site");
});

test("Bun's file content host reads checkout files without a document base", async () => {
  const directory = await mkdtemp(join(tmpdir(), "file-content-host-"));
  try {
    await writeFile(join(directory, "fixture.txt"), "checkout bytes ✓");
    const host = createFetchFileContentHost(pathToFileURL(directory + "/"));
    expect(await (await host.readSiteFile("fixture.txt")).text()).toBe("checkout bytes ✓");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("only files of the site itself are read", async () => {
  let asked = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      asked++;
      return new Response("bytes");
    },
  });
  try {
    const host = createFetchFileContentHost(new URL("preview/", server.url));
    for (const path of [
      new URL("other", server.url).href,
      `//${server.url.host}/other`,
      "/other",
      "../other",
      "a/%2e%2e/../../other",
      "..%2fother",
      "..\\other",
      "file:///x",
      "data:text/plain,x",
      "blob:x",
      "a\tb",
      "\n//example.com/x",
      // Relative to a base of the same scheme, an address to any other.
      "http:music/x.mid",
      "https:example.com/x",
    ])
      await rejects(host.readSiteFile(path), /not a file of this site/);
    expect(asked).toBe(0);
    expect(await (await host.readSiteFile("music/x.mid")).text()).toBe("bytes");
  } finally {
    await server.stop(true);
  }
});
