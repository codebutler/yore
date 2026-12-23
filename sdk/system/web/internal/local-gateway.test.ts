import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_FILE_LABEL,
  isSameLocalOrigin,
  matchLocalFileHost,
  renderNoFolderPage,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { serveLocalFileRequest } from "./local-gateway.ts";
import { registerPageVmFactory } from "../render.ts";
import { WELCOME_TO_YORENET_PATH } from "./system-pages.ts";

const ZONES = ["yore.internal", "buzz.internal"];

describe("matchLocalFileHost", () => {
  test("matches local.<zone>", () => {
    expect(matchLocalFileHost("local.yore.internal", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("local.yore.internal:80", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("LOCAL.YORE.INTERNAL", ZONES)).toBe("yore.internal");
  });

  test("rejects peer hosts and unknown zones", () => {
    expect(matchLocalFileHost("alice-abcd.efgh.yore.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost("local.other.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost(undefined, ZONES)).toBeNull();
  });

  test("label constant is local", () => {
    expect(LOCAL_FILE_LABEL).toBe("local");
  });
});

describe("vfsPathFromRequestPath", () => {
  test("normalizes and decodes", () => {
    expect(vfsPathFromRequestPath("/Home/Sites/index.md")).toBe("/Home/Sites/index.md");
    expect(vfsPathFromRequestPath("Home/x")).toBe("/Home/x");
    expect(vfsPathFromRequestPath("/Home/%20x")).toBe("/Home/ x");
  });

  test("resolves .. by popping the preceding segment (not a subtree jail — see isSameLocalOrigin for the real access boundary)", () => {
    expect(vfsPathFromRequestPath("/Home/../Etc/passwd")).toBe("/Etc/passwd");
    expect(vfsPathFromRequestPath("/Home/foo/../../Etc")).toBe("/Etc");
    expect(vfsPathFromRequestPath("/../Home")).toBe("/Home");
  });
});

describe("isSameLocalOrigin", () => {
  const HOST = "local.yore.internal";

  test("allows an absent header (top-level navigation, address-bar entry)", () => {
    expect(isSameLocalOrigin(HOST, undefined)).toBe(true);
    expect(isSameLocalOrigin(HOST, "")).toBe(true);
  });

  test("allows a header naming this same origin", () => {
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal/some/page")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://LOCAL.YORE.INTERNAL:80/x")).toBe(true);
  });

  test("rejects a header naming a different origin", () => {
    expect(isSameLocalOrigin(HOST, "https://evil.example.com/")).toBe(false);
    expect(isSameLocalOrigin(HOST, "http://alice-abcd.efgh.yore.internal/")).toBe(false);
  });

  test("rejects a malformed header", () => {
    expect(isSameLocalOrigin(HOST, "not a url")).toBe(false);
  });
});

describe("renderNoFolderPage", () => {
  test("names the folder, escaped, and lists nothing", () => {
    const html = renderNoFolderPage("/System/<x>/");
    expect(html).toContain("<title>/System/&lt;x&gt; has no page</title>");
    expect(html).not.toContain("<a ");
  });
});

describe("serveLocalFileRequest", () => {
  test("serves bundled /System/Web welcome page via site-root VFS readBlob under Bun/native", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-gateway-native-"));
    const vfs = createNativeVfs({ rootDirectory: dir, catalog: [] });
    const release = bindFileSystem(vfs);
    try {
      const response = await serveLocalFileRequest({
        path: encodeURI(WELCOME_TO_YORENET_PATH),
        method: "GET",
      });
      expect(response.status).toBe(200);
      expect(response.headers?.["content-type"]).toContain("text/html");
      expect(typeof response.body).toBe("string");
      expect(response.body as string).toContain("Welcome to YoreNet");

      const head = await serveLocalFileRequest({
        path: encodeURI(WELCOME_TO_YORENET_PATH),
        method: "HEAD",
      });
      expect(head.status).toBe(200);
      expect(head.body).toBe("");
    } finally {
      release();
      await vfs.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test("a real disk's files are pages: a folder's index, Markdown, a document as it is", async () => {
  const LATIN = Uint8Array.from("<!doctype html><meta charset=latin1>\xe9", (c) => c.charCodeAt(0));
  const disk: Record<string, Uint8Array> = {
    "/site/index.html": LATIN,
    "/site/notes.md": new TextEncoder().encode("# Notes"),
    "/site/counter.md": new TextEncoder().encode("<?wren var secret = 1 ?>"),
  };
  const entry = (path: string) => ({ type: "file", path, name: path.replace(/^.*\//, "") });
  const fake = {
    resolveAlias: () => Promise.resolve(null),
    stat: (path: string) =>
      Promise.resolve(
        path === "/site" ? { type: "folder", path } : disk[path] ? entry(path) : null,
      ),
    list: () => Promise.resolve(Object.keys(disk).map(entry)),
    readBlob: (path: string) => Promise.resolve(new Blob([disk[path] ?? ""] as BlobPart[])),
  };
  const release = bindFileSystem(fake as unknown as Parameters<typeof bindFileSystem>[0]);
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  const get = (path: string) => serveLocalFileRequest({ path, method: "GET" });
  try {
    expect((await get("/site")).body).toEqual(LATIN);
    expect((await get("/site/")).body).toEqual(LATIN);
    // Which is no folder, and asks as one.
    expect((await get("/site/notes.md/")).status).toBe(404);
    expect((await get("/site/notes.md")).body).toContain("<h1");
    const failed = await get("/site/counter.md");
    expect(failed.status).toBe(500);
    expect(failed.body).toContain("no Wren here");
    expect(failed.body).not.toContain("secret");
  } finally {
    release();
  }
});
