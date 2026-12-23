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

/** A disk of these files, or of the browser's records of `type`. */
function bindDisk(disk: Record<string, Uint8Array>, type = "file") {
  const entry = (path: string) => ({
    type,
    path,
    name: path.replace(/^.*\//, ""),
    ...(type === "file" ? {} : { body: new TextDecoder().decode(disk[path]) }),
  });
  const isFolder = (path: string) => Object.keys(disk).some((each) => each.startsWith(`${path}/`));
  const fake = {
    folder: () => "/home/Site",
    appDataFolder: (id: string) => `/home/data/${id}`,
    resolveAlias: () => Promise.resolve(null),
    stat: (path: string) =>
      Promise.resolve(disk[path] ? entry(path) : isFolder(path) ? { type: "folder", path } : null),
    list: (path: string) =>
      Promise.resolve(
        Object.keys(disk)
          .filter((each) => each.startsWith(`${path}/`))
          .map(entry),
      ),
    readBlob: (path: string) => Promise.resolve(new Blob([disk[path] ?? ""] as BlobPart[])),
  };
  return bindFileSystem(fake as unknown as Parameters<typeof bindFileSystem>[0]);
}
const bytes = (text: string) => new TextEncoder().encode(text);
const get = (path: string) => serveLocalFileRequest({ path, method: "GET" });

test("a real disk's files are pages: a folder's index, Markdown, a document as it is", async () => {
  const LATIN = Uint8Array.from("<!doctype html><meta charset=latin1>\xe9", (c) => c.charCodeAt(0));
  const release = bindDisk({
    "/home/Site/index.html": LATIN,
    "/home/Site/notes.md": bytes("# Notes"),
    "/home/Site/counter.md": bytes("<?wren var secret = 1 ?>"),
  });
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  try {
    expect((await get("/home/Site")).body).toEqual(LATIN);
    expect((await get("/home/Site/")).body).toEqual(LATIN);
    // Which is no folder, and asks as one.
    expect((await get("/home/Site/notes.md/")).status).toBe(404);
    expect((await get("/home/Site/notes.md")).body).toContain("<h1");
    const failed = await get("/home/Site/counter.md");
    expect(failed.status).toBe(500);
    expect(failed.body).toContain("no Wren here");
    expect(failed.body).not.toContain("secret");
  } finally {
    release();
  }
});

test("a script runs in a page of the user's own site, and in no other file", async () => {
  let ran = 0;
  registerPageVmFactory(() => {
    ran++;
    return Promise.reject(new Error("it ran"));
  });
  const PHP = "<!doctype html><p>before <?= 1 ?> after";
  const README = '# PHP\n\n```\n<?= $name ?>\n```\n\n<?wren Store.set("n", 1) ?>';
  const disk = {
    "/home/Downloads/page.html": bytes(PHP),
    "/home/Downloads/README.md": bytes(README),
    "/home/Site2/page.html": bytes(PHP),
    "/home/Site/page.html": bytes(PHP),
    "/home/data/web/Public/page.md": bytes(README),
  };
  // The browser's own filesystem keeps a page as a record, wherever it is.
  for (const type of ["file", "webpage", "note"]) {
    const release = bindDisk(disk, type);
    try {
      ran = 0;
      for (const path of ["/home/Downloads/page.html", "/home/Site2/page.html"]) {
        const { status, body } = await get(path);
        const text = typeof body === "string" ? body : new TextDecoder().decode(body);
        expect([path, status, text]).toEqual([path, 200, PHP]);
      }
      const readme = await get("/home/Downloads/README.md");
      expect(readme.status).toBe(200);
      expect(readme.body).toContain("&lt;?= $name ?&gt;");
      expect(ran).toBe(0);
      expect((await get("/home/Site/page.html")).status).toBe(500);
      expect((await get("/home/data/web/Public/page.md")).status).toBe(500);
      expect(ran).toBe(2);
    } finally {
      release();
    }
  }
});
